// The people pages in a real browser, driven by agent-browser (Vercel Labs), because what a browser
// sends with a form (Origin, Sec-Fetch-Site) depends on the page's own headers. Access is stood in for
// by the signed header the browser sends on every request.
import { execFile } from "node:child_process";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { writeZip } from "../packages/cli/src/zip";
import type { Browser } from "playwright-core";
import { launchTestBrowser, waitForExpr } from "./pw";
import { AUTHOR, VIEWER } from "./global-setup";
import { axeViolations } from "./a11y";
import { accessJwt, api, base } from "./helpers";

const run = promisify(execFile);
const BIN = join(process.cwd(), "node_modules/.bin/agent-browser");
const SESSION = `htmlgate-test-${process.pid}`;
let evil: Server;
let evilUrl: string;

/** One agent-browser command in a headless session (this file's own unless named). */
async function abIn(session: string, ...args: string[]): Promise<string> {
  const { stdout } = await run(BIN, ["--session", session, ...args], { timeout: 30_000 });
  return stdout.trim();
}
const ab = (...args: string[]) => abIn(SESSION, ...args);

/** Waits until the page's transitions (the cross-page view transition, the reveal fade) have finished,
 *  as a person would before clicking: a click during a view transition lands on its overlay. */
const settle = (session = SESSION) => abIn(session, "wait", "--fn", "document.getAnimations().length === 0");

/** Creates a token by filling in the token page, as the Author would, in the given browser session. */
async function createTokenIn(session: string, name: string): Promise<string> {
  await abIn(session, "open", `${base}/tokens`);
  await abIn(session, "find", "label", "Name", "fill", name);
  await abIn(session, "find", "role", "button", "click", "--name", "Create token");
  await abIn(session, "wait", "--text", "Copy it now");
  await settle(session);
  return abIn(session, "get", "text", "#new-token");
}
const createTokenInPage = (name: string) => createTokenIn(SESSION, name);

beforeAll(async () => {
  await ab("open", "about:blank");
  await ab("set", "headers", JSON.stringify({ "cf-access-jwt-assertion": await accessJwt(AUTHOR) }));
  // A page on another site (localhost, while the Instance is on 127.0.0.1) that auto-submits to the token page,
  // or, at /erase/<slug>, to the erase form.
  evil = createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    const erase = /^\/erase\/([A-Za-z0-9]{12})$/.exec(req.url ?? "");
    res.end(erase
      ? `<form method="post" action="${base}/erase"><input name="share" value="${erase[1]}"><input name="confirm" value="1"></form><script>document.forms[0].submit()</script>`
      : `<form method="post" action="${base}/tokens"><input name="name" value="stolen"></form><script>document.forms[0].submit()</script>`);
  });
  await new Promise<void>((r) => evil.listen(0, "127.0.0.1", r));
  evilUrl = `http://localhost:${(evil.address() as { port: number }).port}/`;
});

afterAll(async () => {
  await ab("close").catch(() => {});
  // beforeAll may have failed (Chrome did not start) before the server existed; keep that error the only one.
  if (evil) await new Promise<void>((r) => evil.close(() => r()));
});

const AUDIT = `${SESSION}-a11y`;

/** axe violations on the audit session's current page, limited to WCAG 2.x A and AA rules. */
const violations = () => axeViolations((...args) => abIn(AUDIT, ...args));

describe("accessibility of every page, in light and dark", () => {
  afterAll(async () => abIn(AUDIT, "close").catch(() => {}));

  test.each(["light", "dark"])("%s: home, tokens, a new token, the viewer and not-found pass axe for WCAG 2.2 AA", async (scheme) => {
    await abIn(AUDIT, "open", "about:blank");
    await abIn(AUDIT, "set", "media", scheme);
    // Headers are set after the media, which resets them.
    await abIn(AUDIT, "set", "headers", JSON.stringify({ "cf-access-jwt-assertion": await accessJwt(AUTHOR) }));
    await abIn(AUDIT, "open", `${base}/tokens`);
    await abIn(AUDIT, "find", "label", "Name", "fill", `a11y ${scheme}`);
    await abIn(AUDIT, "find", "role", "button", "click", "--name", "Create token");
    await abIn(AUDIT, "wait", "--text", "Copy it now");
    await settle(AUDIT);
    const call = api(await abIn(AUDIT, "get", "text", "#new-token"));
    expect(await violations(), "tokens with a new token").toEqual([]);
    const { json: d } = await call("POST", "/api/shares", { html: "<!doctype html><title>t</title><h1>Hello</h1>", title: "A Share with a fairly long title for the bar" });
    await call("PUT", `/api/shares/${d.slug}`, { html: "<!doctype html><title>t</title><h1>Two</h1>" });
    expect((await call("POST", `/api/shares/${d.slug}/visibility`, { public: true })).status).toBe(200);
    await abIn(AUDIT, "open", `${base}/shares/${d.slug}/settings`);
    await abIn(AUDIT, "wait", "--text", "Link settings");
    await abIn(AUDIT, "set", "viewport", "375", "812");
    await settle(AUDIT);
    expect(await violations(), "settings at phone width").toEqual([]);
    await abIn(AUDIT, "set", "viewport", "1280", "900");
    await settle(AUDIT);
    expect(await violations(), "settings at desktop width").toEqual([]);
    await abIn(AUDIT, "find", "label", "Tags", "fill", '{"status":"browser"}');
    await abIn(AUDIT, "find", "role", "button", "click", "--name", "Save settings");
    await abIn(AUDIT, "wait", "--text", "Settings saved.");
    expect((await call("GET", `/api/shares/${d.slug}/settings`)).json.tags).toEqual({ status: "browser" });
    // One navigation to the Share, so the metrics table has a row to audit rather than its empty state.
    await abIn(AUDIT, "open", `${base}/s/${d.slug}`);
    await settle(AUDIT);
    // The report's numbers have to be readable in a real browser: visible text, inside the board, and no hidden
    // count cells (the first version of this page passed its HTML test and still showed empty cells).
    await abIn(AUDIT, "open", `${base}/metrics`);
    await abIn(AUDIT, "wait", ".hg-data-row .hg-col-views_recent .hg-views-num");
    await settle(AUDIT);
    // `eval` answers with the printed value, so a JSON string comes back quoted once more.
    const printed: unknown = JSON.parse(await abIn(AUDIT, "eval", `JSON.stringify((() => {
      const table = document.querySelector(".hg-table").getBoundingClientRect();
      const cell = document.querySelector(".hg-data-row .hg-col-views_recent");
      const box = cell.getBoundingClientRect();
      const number = cell.querySelector(".hg-views-num");
      const total = document.querySelector(".hg-data-row .hg-col-views_total .hg-views-num");
      return {
        number: number ? number.textContent.trim() : "",
        numberVisible: number ? number.getBoundingClientRect().width > 0 && number.checkVisibility({ visibilityProperty: true }) : false,
        total: total ? total.textContent.trim() : "",
        totalVisible: total ? total.getBoundingClientRect().width > 0 && total.checkVisibility({ visibilityProperty: true }) : false,
        width: Math.round(box.width),
        inside: box.right <= table.right + 1 && box.left >= table.left - 1,
        rows: document.querySelectorAll(".hg-data-row").length,
      };
    })())`));
    const layout = (typeof printed === "string" ? JSON.parse(printed) : printed) as {
      number: string; numberVisible: boolean; total: string; totalVisible: boolean; width: number; inside: boolean; rows: number;
    };
    expect(layout.rows).toBeGreaterThan(0);
    expect(layout.width).toBeGreaterThan(0);
    expect(layout.inside, "the count stays inside the table").toBe(true);
    expect(layout.number, "the count cell holds the number itself").toMatch(/^\d+$/);
    expect(layout.numberVisible, "the number is rendered, not hidden").toBe(true);
    expect(layout.total, "the all-time cell holds the number itself").toMatch(/^\d+$/);
    expect(layout.totalVisible, "the all-time count is rendered too").toBe(true);
    for (const [label, path] of [["home", "/"], ["tokens", "/tokens"], ["metrics", "/metrics"], ["viewer", `/s/${d.slug}`]]) {
      await abIn(AUDIT, "open", `${base}${path}`);
      await settle(AUDIT);
      expect(await violations(), label).toEqual([]);
    }
    // The Author's Erase question, open over the Share.
    await abIn(AUDIT, "open", `${base}/s/${d.slug}`);
    await settle(AUDIT);
    await abIn(AUDIT, "click", "details.confirm summary");
    expect(await violations(), "viewer with Erase open").toEqual([]);
    // The not-found page is sandboxed (an opaque origin with no scripts), where axe cannot run.
    // Audit the same bytes from a data URL instead: same markup and styles, minus the sandbox.
    const notFound = await (await fetch(`${base}/p/ZZZZZZZZZZZZ`)).text();
    await abIn(AUDIT, "open", `data:text/html;base64,${Buffer.from(notFound).toString("base64")}`);
    await settle(AUDIT);
    expect(await violations(), "not found").toEqual([]);
    // At phone width: the Author's board, the tokens list and the viewer, which all change layout there.
    await abIn(AUDIT, "set", "viewport", "390", "844");
    for (const [label, path] of [["home", "/"], ["tokens", "/tokens"], ["metrics", "/metrics"], ["viewer", `/s/${d.slug}?v=1`]]) {
      await abIn(AUDIT, "open", `${base}${path}`);
      await settle(AUDIT);
      expect(await violations(), `${label} at 390 px`).toEqual([]);
      expect(await abIn(AUDIT, "eval", "document.documentElement.scrollWidth <= window.innerWidth"), `${label} scrolls sideways`).toBe("true");
      if (path === "/metrics") {
        await abIn(AUDIT, "wait", ".hg-data-row .hg-col-views_total .hg-views-num");
        expect(await abIn(AUDIT, "eval", `(() => {
          const header = document.querySelector('.hg-th.hg-col-views_total');
          const rows = Array.from(document.querySelectorAll('.hg-data-row'));
          return rows.length > 0 && header !== null && header.textContent.trim().includes('All time') &&
            rows.every(row => {
              const cell = row.querySelector('.hg-col-views_total');
              const number = cell?.querySelector('.hg-views-num');
              return cell?.getAttribute('data-label') === 'All time' &&
                /^\\d+$/.test(number?.textContent.trim() ?? '') && number.checkVisibility({ visibilityProperty: true });
            });
        })()`), "each phone metrics row shows a labeled all-time count").toBe("true");
      }
    }
    await abIn(AUDIT, "find", "role", "link", "click", "--name", "Public link");
    expect(await abIn(AUDIT, "get", "url")).toBe(`${base}/p/${d.slug}?v=1`);
    await abIn(AUDIT, "open", `${base}/s/${d.slug}`);
    await settle(AUDIT);
    await abIn(AUDIT, "click", "details.confirm summary");
    expect(await violations(), "viewer with Erase open at 390 px").toEqual([]);
    expect(await abIn(AUDIT, "eval", "(() => { const r = document.querySelector('details.confirm .ask').getBoundingClientRect(); return r.left >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight; })()"), "Erase question on screen").toBe("true");
    // A Viewer's home, with the Viewer's own sign-in.
    await abIn(AUDIT, "set", "headers", JSON.stringify({ "cf-access-jwt-assertion": await accessJwt(VIEWER) }));
    await abIn(AUDIT, "open", `${base}/`);
    await settle(AUDIT);
    expect(await violations(), "a Viewer's home").toEqual([]);
  }, 180_000);
});

describe("the pages work by keyboard and touch", () => {
  const KB = `${SESSION}-kb`;
  afterAll(async () => abIn(KB, "close").catch(() => {}));

  test("the stylesheet applies under the CSP, the first Tab reaches the skip link, and every control is at least 24 px", async () => {
    await abIn(KB, "open", "about:blank");
    await abIn(KB, "set", "headers", JSON.stringify({ "cf-access-jwt-assertion": await accessJwt(AUTHOR) }));
    const call = api(await createTokenIn(KB, "keyboard"));
    const { json: d } = await call("POST", "/api/shares", { html: "<!doctype html><title>t</title><h1>Hi</h1>", title: "Keyboard" });
    // A one-letter title makes the shortest link the board can draw: it must still be a 24 px target.
    await call("POST", "/api/shares", { html: "<!doctype html><title>t</title><h1>K</h1>", title: "K" });
    for (const path of ["/", "/tokens", `/s/${d.slug}`]) {
      await abIn(KB, "open", `${base}${path}`);
      await settle(KB);
      // A custom property only the page's own stylesheet sets: a blocked stylesheet leaves it empty.
      expect(await abIn(KB, "eval", "getComputedStyle(document.documentElement).getPropertyValue('--signal').trim().length > 0"), path).toBe("true");
      if (path.startsWith("/s/")) {
        // Reproduce a streamed toolbar even if the whole response arrived in one packet.
        expect(await abIn(KB, "eval", `(() => {
          const title = document.querySelector(".bar .title");
          const meta = document.querySelector(".bar .meta");
          const actions = [...meta.children];
          meta.replaceChildren(actions[0]);
          const top = title.getBoundingClientRect().top;
          const height = meta.offsetHeight;
          meta.replaceChildren(...actions);
          for (const link of meta.querySelectorAll(".open")) meta.append(link.cloneNode(true));
          const stable = meta.offsetHeight > height && title.getBoundingClientRect().top === top;
          meta.replaceChildren(...actions);
          return stable;
        })()`), "streamed links must not recenter the title").toBe("true");
      }
      await abIn(KB, "press", "Tab");
      expect(await abIn(KB, "eval", "document.activeElement.classList.contains('skip')"), `${path}: first Tab`).toBe("true");
      // The shown skip link must not cover another control (axe target-size).
      expect(await axeViolations((...args) => abIn(KB, ...args)), `${path}: skip link shown`).toEqual([]);
      // WCAG 2.5.8: links inside running text are exempt; every other control has a 24 px target.
      const small = await abIn(KB, "eval", `JSON.stringify([...document.querySelectorAll('a[href], button, summary, input')]
        .filter((e) => e.getClientRects().length && getComputedStyle(e).display !== 'inline' && !e.classList.contains('skip'))
        .filter((e) => { const r = e.getBoundingClientRect(); return r.width < 24 || r.height < 24; })
        .map((e) => e.outerHTML.slice(0, 80)))`);
      expect(JSON.parse(JSON.parse(small)), path).toEqual([]);
    }
  }, 120_000);
});

describe("the viewer passes the reader's colour scheme to the Share", () => {
  // A frame's prefers-color-scheme follows the colour-scheme of its iframe element, not the system: a frame
  // styled `color-scheme: light` reported light to every Share under a dark system (Chromium, 2026-12-10).
  test("a framed Share sees the reader's dark or light preference", async () => {
    const browser = await launchTestBrowser();
    try {
      const ctx = await browser.newContext({ extraHTTPHeaders: { "cf-access-jwt-assertion": await accessJwt(AUTHOR) } });
      const page = await ctx.newPage();
      await page.goto(`${base}/tokens`);
      await page.getByLabel("Name").fill("scheme");
      await page.getByRole("button", { name: "Create token" }).click();
      await page.locator("#new-token").waitFor();
      const call = api((await page.locator("#new-token").textContent())!.trim());
      const html = `<!doctype html><title>t</title><meta name="color-scheme" content="light dark"><p id="s"></p>
<script>document.getElementById("s").textContent = "scheme-" + (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");</script>`;
      const { json: d } = await call("POST", "/api/shares", { html, title: "Scheme" });
      for (const scheme of ["dark", "light"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.goto(`${base}/s/${d.slug}`);
        const text = await page.frameLocator("#share").locator("#s").textContent();
        expect(text, scheme).toBe(`scheme-${scheme}`);
      }
    } finally {
      await browser.close();
    }
  }, 60_000);
});

describe("the token page in a real browser", () => {
  let pwBrowser: Browser | undefined;
  let pwPage: import("playwright-core").Page;

  async function pwCreateToken(name: string): Promise<string> {
    await pwPage.goto(`${base}/tokens`);
    await waitForExpr(pwPage, "document.getAnimations().length === 0");
    await pwPage.getByLabel("Name").fill(name);
    await pwPage.getByRole("button", { name: "Create token" }).click();
    await pwPage.locator("#new-token").waitFor();
    await waitForExpr(pwPage, "document.getAnimations().length === 0");
    return (await pwPage.locator("#new-token").textContent())!.trim();
  }

  beforeAll(async () => {
    pwBrowser = await launchTestBrowser();
    const ctx = await pwBrowser.newContext({ extraHTTPHeaders: { "cf-access-jwt-assertion": await accessJwt(AUTHOR) } });
    pwPage = await ctx.newPage();
  });

  afterAll(async () => {
    await pwBrowser?.close();
  });

  test("the Author creates a token by submitting the form, and it works on the API", async () => {
    const token = await pwCreateToken("browser laptop");
    expect(token).toMatch(/^hg_[A-Za-z0-9]{40}$/);
    expect((await api(token)("GET", "/api/shares")).status).toBe(200);
  });

  test("the Author revokes a token with its button, and it stops working", async () => {
    const token = await pwCreateToken("browser revoke");
    // Revoking takes two steps: open the row's Revoke control, then confirm.
    await pwPage.locator('details[data-token-name="browser revoke"] summary').click();
    await pwPage.locator('details[data-token-name="browser revoke"]').getByText("stop working on their next request").waitFor();
    await pwPage.getByRole("button", { name: "Revoke browser revoke" }).click();
    // After POST /tokens/:id/revoke redirects to GET /tokens, the interactive tokens board renders the revoked row.
    await waitForExpr(
      pwPage,
      `!document.querySelector('button[aria-label="Revoke browser revoke"]') && [...document.querySelectorAll('.hg-data-row.is-revoked .hg-token-name')].some((e) => e.textContent?.trim() === 'browser revoke')`,
    );
    expect((await api(token)("GET", "/api/shares")).status).toBe(401);
  });

  test("the Author erases a Share from its page, and its link stops working", async () => {
    const call = api(await pwCreateToken("browser erase"));
    const { json: d } = await call("POST", "/api/shares", { html: "<!doctype html><title>t</title><h1>Bye</h1>", title: "To erase" });
    await pwPage.goto(`${base}/s/${d.slug}`);
    await waitForExpr(pwPage, "document.getAnimations().length === 0");
    await pwPage.locator("details.confirm summary").click();
    await pwPage.getByText("You cannot undo this in htmlgate.").waitFor();
    await pwPage.getByRole("button", { name: "Erase for good" }).click();
    await pwPage.getByText("is no longer available").waitFor();
    expect(await pwPage.locator('.notice[role="status"]').textContent()).toContain("Stored files are deleted separately");
    expect(pwPage.url()).toBe(`${base}/?erased=${d.slug}`);
    expect((await call("GET", `/api/shares/${d.slug}`)).status).toBe(404);
  });

  test("a form on another site cannot erase a Share, even with the Author's browser", async () => {
    const call = api(await pwCreateToken("erase-attack-form"));
    const { json: d } = await call("POST", "/api/shares", { html: "<!doctype html><title>t</title><h1>Keep</h1>", title: "Keep me" });
    await pwPage.goto(`${evilUrl}erase/${d.slug}`);
    // Any answer: refused, the question, or erased; so a missing check fails the assertion below, not this wait.
    await waitForExpr(pwPage, `/Refused|Erase this Share\\?|is no longer available/.test(document.body?.innerText ?? '')`);
    expect(await pwPage.locator("body").innerText()).toContain("Refused");
    expect((await call("GET", `/api/shares/${d.slug}`)).status).toBe(200);
  });

  test("a Share's own script cannot erase another Share through the Author's browser", async () => {
    const call = api(await pwCreateToken("erase-attack-share"));
    const { json: victim } = await call("POST", "/api/shares", { html: "<!doctype html><title>t</title><h1>Keep</h1>", title: "Victim" });
    const html = `<!doctype html><title>x</title><script>
      fetch("/erase", { method: "POST", credentials: "include", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "share=${victim.slug}&confirm=1" })
        .then(r => r.text()).then(t => { document.title = "fetched " + t.length; }, () => { document.title = "blocked"; });
    </script>`;
    const { json: d } = await call("POST", "/api/shares", { html, title: "attack" });
    await pwPage.goto(`${base}/s/${d.slug}/raw`);
    await waitForExpr(pwPage, `document.title !== 'x'`);
    expect((await call("GET", `/api/shares/${victim.slug}`)).status).toBe(200);
  });

  test("a form on another site cannot create a token, even with the Author's browser", async () => {
    await pwPage.goto(evilUrl);
    // Wait for either answer, so a token page that accepts the form fails this assertion instead of a wait timeout.
    await waitForExpr(pwPage, `/Refused|Copy it now/.test(document.body?.innerText ?? '')`);
    expect(await pwPage.locator("body").innerText()).toContain("Refused");
    expect(await pwPage.locator("#new-token").count()).toBe(0);
  });

  test("a Share's own script cannot create a token through the Viewer's browser", async () => {
    const call = api(await pwCreateToken("share-attack-setup"));
    const before = (await call("GET", "/api/tokens")).json.data.length;
    const html = `<!doctype html><title>x</title><script>
      fetch("/tokens", { method: "POST", credentials: "include", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "name=from-share" })
        .then(r => r.text()).then(t => { document.title = "fetched " + t.length; }, () => { document.title = "blocked"; });
    </script>`;
    const { json: d } = await call("POST", "/api/shares", { html, title: "attack" });
    await pwPage.goto(`${base}/s/${d.slug}/raw`);
    await waitForExpr(pwPage, `document.title !== 'x'`);
    expect((await call("GET", "/api/tokens")).json.data.length).toBe(before);
  });
});

describe("a Gated site in a real browser", () => {
  test("its files load under the viewer's ticket in a session that carries no Access token at all", async () => {
    const files: Record<string, string> = {
      "index.html": `<!doctype html><html lang="en"><title>site</title><link rel="stylesheet" href="css/style.css">
<p id="p">styled</p><img id="img" src="img/dot.svg" alt="dot" width="4" height="4">
<iframe id="nested" src="docs/index.html" title="nested"></iframe>
<script type="module" src="js/main.mjs"></script>
<script>
addEventListener("message", (e) => { if (e.data === "nested") document.body.dataset.nested = "yes"; });
fetch("data.json").then((r) => r.json()).then((j) => { document.body.dataset.fetched = String(j.ok); }, () => { document.body.dataset.fetched = "failed"; });
</script></html>`,
      "css/style.css": "#p { color: rgb(1, 2, 3); }",
      "img/dot.svg": '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4" fill="#123"/></svg>',
      "js/main.mjs": 'import { v } from "./dep.mjs"; document.body.dataset.module = v;',
      "js/dep.mjs": 'export const v = "yes";',
      "data.json": '{"ok":true}',
      "docs/index.html": '<!doctype html><title>docs</title><script>parent.postMessage("nested", "*")</script>',
    };
    const zip = writeZip(Object.entries(files).map(([path, text]) => ({ path, data: new TextEncoder().encode(text) })));
    const browser = await launchTestBrowser();
    try {
      const authCtx = await browser.newContext({ extraHTTPHeaders: { "cf-access-jwt-assertion": await accessJwt(AUTHOR) } });
      const authPage = await authCtx.newPage();
      await authPage.goto(`${base}/tokens`);
      await authPage.getByLabel("Name").fill("site");
      await authPage.getByRole("button", { name: "Create token" }).click();
      await authPage.locator("#new-token").waitFor();
      const token = (await authPage.locator("#new-token").textContent())!.trim();
      const res = await fetch(`${base}/api/shares?title=Site`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/zip" }, body: zip });
      const slug = ((await res.json()) as any).slug as string;

      // The viewer, as the signed-in Author sees it, frames the site under a ticket.
      await authPage.goto(`${base}/s/${slug}`);
      const src = await authPage.locator("#share").getAttribute("src");
      expect(src).toMatch(/^\/f\/[A-Za-z0-9_-]+\/$/);

      // A context with no headers at all opens that same address: everything the site loads must come by ticket alone.
      const anonCtx = await browser.newContext();
      const anonPage = await anonCtx.newPage();
      await anonPage.goto(base + src!);
      await waitForExpr(anonPage, `document.body && document.body.dataset.fetched !== undefined && document.body.dataset.module !== undefined`);
      expect(await anonPage.evaluate(`getComputedStyle(document.getElementById('p')).color`)).toContain("rgb(1, 2, 3)");
      expect(await anonPage.evaluate(`document.getElementById('img').naturalWidth`)).toBe(4);
      expect(await anonPage.evaluate(`document.body.dataset.fetched`)).toContain("true");
      expect(await anonPage.evaluate(`document.body.dataset.module`)).toContain("yes");
      // A frame of the site's own page is refused: its parent is an opaque origin, which frame-ancestors 'self' does not
      // match. Measured in Chromium on 2026-10-09 and documented as a limit in docs/operator.md.
      await anonPage.waitForTimeout(1500);
      expect(await anonPage.evaluate(`document.body.dataset.nested ?? 'no'`)).toContain("no");
    } finally {
      await browser.close();
    }
  });
});
