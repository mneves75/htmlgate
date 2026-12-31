// The people pages in a real browser, because what a browser sends with a form (Origin, Sec-Fetch-Site) depends on the
// page's own headers. Access is stood in for by the signed header the browser sends on every request.
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Page } from "playwright-core";
import { writeZip } from "./fixtures/zip";
import { api, base, signedIn } from "./helpers";
import { AUTHOR, close, listen, VIEWER } from "./instance";
import { axe, newPage, sideways, still, waitForExpr } from "./pw";

let page: Page;
let evil: Server;
let evilUrl: string;

beforeAll(async () => {
  page = await newPage(await signedIn(AUTHOR));
  // A page on another site (localhost, while the Instance is on 127.0.0.1) that auto-submits to the token page,
  // or, at /erase/<slug>, to the erase form.
  evil = createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    const erase = /^\/erase\/([A-Za-z0-9]{12})$/.exec(req.url ?? "");
    res.end(erase
      ? `<form method="post" action="${base}/erase"><input name="share" value="${erase[1]}"><input name="confirm" value="1"></form><script>document.forms[0].submit()</script>`
      : `<form method="post" action="${base}/tokens/new"><input name="name" value="stolen"></form><script>document.forms[0].submit()</script>`);
  });
  evilUrl = (await listen(evil)).replace("127.0.0.1", "localhost");
});
// Without its server when Chrome did not start: that error stays the only one.
afterAll(() => evil && close(evil));

/** Opens a page and waits as a person would before a click: one during a transition lands on what covers the page. */
const visit = async (path: string) => {
  await page.goto(base + path);
  await still(page);
};
/** Creates a token by filling in the token page, as the Author would. */
async function createToken(name: string): Promise<string> {
  await visit("/tokens");
  await page.getByLabel("Name").fill(name);
  await page.getByRole("button", { name: "Create token" }).click();
  await page.locator("#new-token").waitFor();
  await still(page);
  return (await page.locator("#new-token").textContent())!.trim();
}
const HTML = "<!doctype html><title>t</title><h1>Hello</h1>";
const publish = async (call: ReturnType<typeof api>, title: string, html = HTML) => (await call("POST", "/api/shares", { html, title })).json.slug as string;
const eraseOpen = async (slug: string) => {
  await visit(`/s/${slug}`);
  await page.locator("details.confirm summary").click();
};

test.each(["light", "dark"] as const)("%s: every page passes axe for WCAG 2.2 AA, and at phone width none scrolls sideways", async (colorScheme) => {
  await page.emulateMedia({ colorScheme });
  await page.setViewportSize({ width: 1280, height: 900 });
  const call = api(await createToken(`a11y ${colorScheme}`));
  expect(await axe(page), "tokens with a new token").toEqual([]);
  const slug = await publish(call, "A Share with a fairly long title for the bar");
  await call("PUT", `/api/shares/${slug}`, { html: HTML });
  await call("POST", `/api/shares/${slug}/visibility`, { public: true });
  await eraseOpen(slug);
  expect(await axe(page), "viewer with Erase open").toEqual([]);
  // The not-found page is sandboxed (an opaque origin with no scripts), where axe cannot run.
  // Audit the same bytes from a data URL instead: same markup and styles, minus the sandbox.
  const lost = await (await fetch(`${base}/p/ZZZZZZZZZZZZ`)).text();
  await page.goto(`data:text/html;base64,${Buffer.from(lost).toString("base64")}`);
  await still(page);
  expect(await axe(page), "not found").toEqual([]);

  // A report's numbers have to be readable: visible text inside the board, with the name of their column beside them on a card.
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await visit("/metrics");
    expect(await page.evaluate(`(() => {
      const board = document.querySelector(".board").getBoundingClientRect(), cells = [...document.querySelectorAll(".hg-data-row :is(.hg-col-views_recent, .hg-col-views_total)")];
      return cells.length > 1 && cells.every((cell) => {
        const number = cell.querySelector(".hg-views-num"), box = number.getBoundingClientRect();
        return /^\\d+$/.test(number.textContent) && number.checkVisibility({ visibilityProperty: true }) && box.width > 0 && box.left >= board.left && box.right <= board.right
          && getComputedStyle(cell, "::before").content === (${width} < 500 ? '"' + cell.dataset.l + '"' : "none");
      });
    })()`), `every count at ${width} px`).toBe(true);
  }
  // At phone width, where the boards and the viewer change layout. The boards' own audits are in test/boards.test.ts.
  for (const path of ["/", "/tokens", "/metrics", `/s/${slug}?v=1`]) {
    await visit(path);
    expect(await sideways(page), path).toBeNull();
  }
  expect(await axe(page), "viewer at 390 px").toEqual([]);
  await page.getByRole("link", { name: "Public link" }).click();
  expect(page.url()).toBe(`${base}/p/${slug}?v=1`);
  await eraseOpen(slug);
  expect(await axe(page), "viewer with Erase open at 390 px").toEqual([]);
  const ask = (await page.locator("details.confirm .ask").boundingBox())!;
  expect(ask.x >= 0 && ask.x + ask.width <= 390 && ask.y + ask.height <= 844, "Erase question on screen").toBe(true);
  const reader = await newPage({ ...(await signedIn(VIEWER)), colorScheme });
  await reader.goto(base);
  expect(await axe(reader), "a Viewer's home").toEqual([]);
}, 120_000);

test("by keyboard and touch: the first Tab reaches the skip link, every control is at least 24 px, and a theme change switches text and background together", async () => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const call = api(await createToken("keyboard"));
  // A one-letter title makes the shortest link the board can draw: it must still be a 24 px target.
  const slug = await publish(call, "K");
  for (const path of ["/", "/tokens", "/metrics", `/shares/${slug}/settings`, `/s/${slug}`]) {
    await visit(path);
    // A custom property only the page's own stylesheet sets: a blocked stylesheet leaves it empty.
    expect(await page.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--signal').trim()"), path).not.toBe("");
    // Text or a background that fades would be unreadable halfway from light to dark.
    expect(await page.evaluate(`[...document.querySelectorAll("*")].filter((e) => {
      const { transitionProperty: what, transitionDuration: time } = getComputedStyle(e);
      return parseFloat(time) > 0 && /(^|, )(all|color|background-color)(,|$)/.test(what);
    }).map((e) => e.className)`), path).toEqual([]);
    // WCAG 2.5.8: links inside running text are exempt; every other control has a 24 px target.
    expect(await page.evaluate(`[...document.querySelectorAll("a[href], button, summary, input, select")]
      .filter((e) => e.checkVisibility({ visibilityProperty: true }) && getComputedStyle(e).display !== "inline" && !e.matches(".skip, .hg-radio"))
      .filter((e) => { const r = e.getBoundingClientRect(); return r.width < 24 || r.height < 24; }).map((e) => e.outerHTML.slice(0, 80))`), path).toEqual([]);
    await page.keyboard.press("Tab");
    expect(await page.evaluate("document.activeElement.className"), `${path}: first Tab`).toBe("skip");
    // The shown skip link must not cover another control (axe target-size).
    expect(await axe(page), `${path}: skip link shown`).toEqual([]);
  }
  // On the viewer, links that stream in after the first one do not recentre the title.
  expect(await page.evaluate(`(() => {
    const title = document.querySelector(".bar .title"), meta = document.querySelector(".bar .meta"), actions = [...meta.children];
    const place = () => [title.getBoundingClientRect().top, meta.offsetHeight];
    meta.replaceChildren(actions[0]);
    const [top, height] = place();
    meta.replaceChildren(...actions, ...[...meta.querySelectorAll(".open")].map((link) => link.cloneNode(true)), ...actions.map((e) => e.cloneNode(true)));
    const [then, taller] = place();
    return taller > height && then === top;
  })()`)).toBe(true);
}, 120_000);

test("a framed Share sees the reader's dark or light preference", async () => {
  // A frame's prefers-color-scheme follows the colour-scheme of its iframe element, not the system: a frame
  // styled `color-scheme: light` reported light to every Share under a dark system (Chromium, 2026-12-10).
  const slug = await publish(api(await createToken("scheme")), "Scheme", `<!doctype html><title>t</title><meta name="color-scheme" content="light dark"><p id="s"></p>
<script>document.getElementById("s").textContent = "scheme-" + (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");</script>`);
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme });
    await page.goto(`${base}/s/${slug}`);
    expect(await page.frameLocator("#share").locator("#s").textContent()).toBe(`scheme-${colorScheme}`);
  }
});

describe("the forms", () => {
  test("the Author creates a token, and it works on the API until they revoke it in two steps", async () => {
    const token = await createToken("browser laptop");
    expect(token).toMatch(/^hg_[A-Za-z0-9]{40}$/);
    const list = async () => (await api(token)("GET", "/api/shares")).status;
    expect(await list()).toBe(200);
    const question = page.locator(":popover-open").getByText("stop working on their next request");
    await page.getByRole("button", { name: "Revoke browser laptop" }).click();
    await question.waitFor();
    // Focus lands on the way back: Enter keeps the token, closes the question and returns to the control.
    await waitForExpr(page, "document.activeElement?.textContent === 'Keep it'");
    await page.keyboard.press("Enter");
    await waitForExpr(page, "!document.querySelector(':popover-open') && document.activeElement?.getAttribute('aria-label') === 'Revoke browser laptop'");
    expect(await list()).toBe(200);
    await page.keyboard.press("Enter");
    await question.waitFor();
    await page.getByRole("button", { name: "Confirm revoke" }).click();
    await page.locator(".is-revoked", { hasText: "browser laptop" }).waitFor();
    expect(await page.getByRole("button", { name: "Revoke browser laptop" }).count()).toBe(0);
    expect(await list()).toBe(401);
  });

  test("the Author erases a Share from its page, and its link stops working", async () => {
    const call = api(await createToken("browser erase"));
    const slug = await publish(call, "To erase");
    await eraseOpen(slug);
    await page.getByText("You cannot undo this in htmlgate.").waitFor();
    await page.getByRole("button", { name: "Erase for good" }).click();
    await page.getByText("is no longer available").waitFor();
    expect(await page.locator('.notice[role="status"]').textContent()).toContain("Stored files are deleted separately");
    expect(page.url()).toBe(`${base}/?erased=${slug}#top`);
    expect((await call("GET", `/api/shares/${slug}`)).status).toBe(404);
  });

  test("on another site can neither erase a Share nor create a token, even with the Author's browser", async () => {
    const call = api(await createToken("attack from a form"));
    const slug = await publish(call, "Keep me");
    for (const path of [`/erase/${slug}`, "/"]) {
      await page.goto(evilUrl + path);
      // Any answer: refused, the question, erased or a token; so a missing check fails the assertion below, not this wait.
      await waitForExpr(page, `/Refused|Erase this Share\\?|is no longer available|Copy it now/.test(document.body?.innerText ?? "")`);
      expect(await page.locator("body").innerText()).toContain("Refused");
    }
    expect(await page.locator("#new-token").count()).toBe(0);
    expect((await call("GET", `/api/shares/${slug}`)).status).toBe(200);
  });

  test("cannot be sent by a Share's own script, for another Share or for a token", async () => {
    const call = api(await createToken("attack from a Share"));
    const victim = await publish(call, "Victim");
    const tokens = async () => (await call("GET", "/api/tokens")).json.data.length as number;
    const before = await tokens();
    const slug = await publish(call, "attack", `<!doctype html><title>x</title><script>
      const post = (path, body) => fetch(path, { method: "POST", credentials: "include", headers: { "content-type": "application/x-www-form-urlencoded" }, body });
      Promise.allSettled([post("/erase", "share=${victim}&confirm=1"), post("/tokens/new", "name=from-share")]).then(() => { document.title = "done"; });
    </script>`);
    await page.goto(`${base}/s/${slug}/raw`);
    await waitForExpr(page, "document.title === 'done'");
    expect((await call("GET", `/api/shares/${victim}`)).status).toBe(200);
    expect(await tokens()).toBe(before);
  });
});

test("a Gated site's files load under the viewer's ticket in a session that carries no Access token at all", async () => {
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
  const token = await createToken("site");
  const zip = writeZip(Object.entries(files).map(([path, text]) => ({ path, data: new TextEncoder().encode(text) })));
  const made = await fetch(`${base}/api/shares?title=Site`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/zip" }, body: zip });

  // The viewer, as the signed-in Author sees it, frames the site under a ticket.
  await page.goto(`${base}/s/${(await made.json<{ slug: string }>()).slug}`);
  const src = (await page.locator("#share").getAttribute("src"))!;
  expect(src).toMatch(/^\/f\/[A-Za-z0-9_-]+\/$/);

  // A browser with no headers at all opens that same address: everything the site loads must come by ticket alone.
  const anyone = await newPage();
  await anyone.goto(base + src);
  await waitForExpr(anyone, "document.body?.dataset.fetched !== undefined && document.body.dataset.module !== undefined");
  // A frame of the site's own page is refused: its parent is an opaque origin, which frame-ancestors 'self' does not
  // match. Measured in Chromium on 2026-10-09 and documented as a limit in docs/operator.md.
  // The page's load event already waited for its frames; a message one sent is delivered before this one.
  await anyone.evaluate(`new Promise((done) => { addEventListener("message", (e) => e.data === "flush" && done()); postMessage("flush", "*"); })`);
  expect(await anyone.evaluate(`[getComputedStyle(document.getElementById("p")).color, document.getElementById("img").naturalWidth, { ...document.body.dataset }]`))
    .toEqual(["rgb(1, 2, 3)", 4, { fetched: "true", module: "yes" }]);
});
