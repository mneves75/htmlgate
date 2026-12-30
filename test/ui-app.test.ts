// End-to-end verification of the redesigned Author app (/ and /shares/:slug/settings):
// UI SDK and server-paginated boards, plus Author-only /ui/api/* trust boundaries.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { BrowserContext, Page } from "playwright-core";
import { abSession, sharedBrowser, waitForExpr } from "./pw";
import { AUTHOR, VIEWER } from "./instance";
import { axeViolations } from "./a11y";
import { accessJwt, api, asPerson, base, localSql, mintToken, page } from "./helpers";
import { RELEASE_DATE, VERSION } from "../src/version";

const ab = abSession();

const SAME = { "content-type": "application/json", "sec-fetch-site": "same-origin" };
const patch = async (path: string, body: unknown, headers: Record<string, string> = SAME) =>
  fetch(base + path, await asPerson(AUTHOR, { method: "PATCH", headers, body: JSON.stringify(body) }));
const post = async (path: string, fields: Record<string, string>) =>
  fetch(base + path, await asPerson(AUTHOR, { method: "POST", headers: { "sec-fetch-site": "same-origin" }, body: new URLSearchParams(fields) }));
const read = async (path: string) => (await (await fetch(base + path, await asPerson(AUTHOR))).json()) as any;
/** A page that holds a secret or asks to destroy something runs no script at all. */
async function zeroScript(r: Response): Promise<string> {
  expect(r.status).toBe(200);
  expect(r.headers.get("content-security-policy")).toContain("default-src 'none'");
  expect(r.headers.get("content-security-policy")).not.toContain("script-src");
  const body = await r.text();
  expect(body).not.toContain("<script");
  return body;
}

describe("Author UI JSON API (/ui/api/*) trust boundaries and pagination/filtering", () => {
  let call: ReturnType<typeof api>;
  const slugs: string[] = [];

  beforeAll(async () => {
    call = api(await mintToken("ui-api-test"));
    for (let i = 0; i < 12; i++) {
      const tagSet = i % 3 === 0 ? { team: "finance", env: "prod" } : i % 3 === 1 ? { team: "design" } : { topic: "" };
      const { json } = await call("POST", "/api/shares", {
        title: `UI Board Item ${String(i + 1).padStart(2, "0")}`,
        html: page(`item ${i}`),
        metadata: tagSet,
      });
      slugs.push(json.slug as string);
    }
    await call("PATCH", `/api/shares/${slugs[0]}/settings`, {
      visibility: "restricted",
      emails: ["secret-guest@example.test"],
    });
    await call("PATCH", `/api/shares/${slugs[1]}/settings`, { visibility: "private" });
    await call("PATCH", `/api/shares/${slugs[2]}/settings`, { visibility: "public" });
  }, 120_000);

  test("rejects anonymous, Viewer, and Guest requests on /ui/api/* and never leaks recipient emails on list", async () => {
    const guest = async (email: string) => ({ headers: { "cf-access-jwt-assertion": await accessJwt(email, { aud: "htmlgate-test-guests" }) } });
    for (const path of ["/ui/api/shares", "/ui/api/tokens", `/ui/api/shares/${slugs[0]}/settings`]) {
      for (const init of [{}, await asPerson(VIEWER), await guest("secret-guest@example.test"), await guest(AUTHOR)]) {
        expect((await fetch(base + path, init)).status, path).toBe(404);
      }
    }

    const listed = "/ui/api/shares?q=UI%20Board%20Item";
    const listRes = await fetch(`${base}${listed}&page=1&pageSize=10`, await asPerson(AUTHOR));
    expect(listRes.status).toBe(200);
    expect(listRes.headers.get("cache-control")).toBe("no-store");
    const listBody = await listRes.text();
    expect(listBody).not.toContain("secret-guest@example.test");
    const parsed = JSON.parse(listBody);
    expect(parsed).toMatchObject({ filteredTotal: 12, pagination: { page: 1, pageSize: 10, totalPages: 2 } });
    expect(parsed.shares).toHaveLength(10);
    expect(parsed.allTags).toContainEqual(expect.objectContaining({ key: "team", value: "finance" }));
    expect((await read(`${listed}&page=2&pageSize=10`)).shares).toHaveLength(2);

    const byTag = await read(`${listed}&tag=team%3Dfinance`);
    expect(byTag.filteredTotal).toBe(4);
    expect(byTag.shares.every((share: { tags: Record<string, string> }) => share.tags.team === "finance")).toBe(true);
    expect(await read(`${listed}&visibility=restricted`)).toMatchObject({ filteredTotal: 1, shares: [{ slug: slugs[0] }] });
    expect((await fetch(`${base}${listed}&sortBy=views_total&sortDir=desc`, await asPerson(AUTHOR))).status).toBe(200);

    // The tokens list never carries a hash or a plaintext token.
    const tokRes = await fetch(`${base}/ui/api/tokens?page=1&pageSize=10&q=ui-api-test&status=active`, await asPerson(AUTHOR));
    expect(tokRes.status).toBe(200);
    expect(tokRes.headers.get("cache-control")).toBe("no-store");
    const tokRaw = await tokRes.text();
    expect(tokRaw).not.toContain("digest");
    expect(tokRaw).not.toContain("hg_");
    expect(JSON.parse(tokRaw).tokens).toContainEqual(expect.objectContaining({ name: "ui-api-test", revoked_at: null }));

    expect(await zeroScript(await post("/tokens", { name: "zero-script-mint-check" }))).toContain('id="new-token"');
  });

  test("PATCH /ui/api/shares/:slug/settings enforces sameOrigin CSRF, the revision it saw and the revocation fence", async () => {
    const target = slugs[0]!;
    const path = `/ui/api/shares/${target}/settings`;
    const form = `/shares/${target}/settings`;
    const access = { visibility: "restricted", emails: ["alice@example.test"], tags: { team: "finance", status: "ok" } };
    const body = { ...access, expectedRevision: (await read(path)).revision };

    expect((await patch(path, body, { "content-type": "application/json", "sec-fetch-site": "cross-site" })).status).toBe(403);
    // An access change needs the revision it was made from, and a safe integer.
    expect((await patch(path, { visibility: "restricted", emails: ["alice@example.test"] })).status).toBe(400);
    expect((await patch(path, { visibility: "private", expectedRevision: "9999999999999999" })).status).toBe(400);

    const ok = await patch(path, body);
    expect(ok.status).toBe(200);
    const saved = (await ok.json()) as any;
    expect(saved).toMatchObject({ ...access, revision: expect.any(String) });

    // Two sessions: A holds the revision of the Public state, B makes the Share Private. A's stale access change is
    // refused; its tag-only save succeeds without restoring Public or removed recipients.
    const pubSave = await patch(path, { visibility: "public", expectedRevision: saved.revision });
    expect(pubSave.status).toBe(200);
    const staleRev = ((await pubSave.json()) as any).revision as string;
    const privSave = await patch(path, { visibility: "private", emails: [], expectedRevision: staleRev });
    expect(privSave.status).toBe(200);
    const privRev = ((await privSave.json()) as any).revision as string;

    expect((await patch(path, { visibility: "public", emails: ["alice@example.test"], expectedRevision: staleRev })).status).toBe(409);
    expect((await post(form, { visibility: "public", emails: "alice@example.test", tags: "{}", revision: staleRev })).status).toBe(409);
    expect((await post(form, { visibility: "public", emails: "", tags: "{}" })).status).toBe(400);

    const tagOnly = await patch(path, { tags: { team: "finance", reviewed: "yes" } });
    expect(tagOnly.status).toBe(200);
    const after = (await tagOnly.json()) as any;
    expect(after).toMatchObject({ visibility: "private", emails: [], tags: { team: "finance", reviewed: "yes" } });
    expect(Number(after.revision)).toBeGreaterThan(Number(privRev));
    expect((await fetch(`${base}/p/${target}`)).status).toBe(404);
    expect((await fetch(`${base}/s/${target}`, await asPerson("alice@example.test"))).status).toBe(404);

    // The erase question stays script-free even when the Author has Shares.
    await zeroScript(await post("/erase", { share: target }));

    // A sign-in from before revoke-all changes nothing.
    await localSql(`INSERT INTO revocations (id, at) VALUES (1, ${Date.now() + 60_000}) ON CONFLICT(id) DO UPDATE SET at = excluded.at`);
    try {
      expect((await patch(path, { visibility: "public", emails: [], tags: {}, expectedRevision: after.revision })).status).toBe(403);
    } finally {
      await localSql("DELETE FROM revocations WHERE id = 1");
    }
  });
});

describe("Redesigned Author UI in a real headless browser", () => {
  let call: ReturnType<typeof api>;
  let targetSlug = "";

  let pwContext: BrowserContext | undefined;
  let pwPage: Page;

  beforeAll(async () => {
    call = api(await mintToken("ui-browser-test"));
    for (let i = 0; i < 12; i++) {
      const { json } = await call("POST", "/api/shares", {
        title: `Browser Table Share ${String(i + 1).padStart(2, "0")}`,
        html: page(`browser ${i}`),
        metadata: i % 2 === 0 ? { sprint: "q4", squad: "core" } : { squad: "growth" },
      });
      if (i === 0) targetSlug = json.slug as string;
    }
    await ab("open", "about:blank");
    await ab("set", "viewport", "1280", "900");
    await ab("set", "headers", JSON.stringify({ "cf-access-jwt-assertion": await accessJwt(AUTHOR) }));
    pwContext = await (await sharedBrowser()).newContext({ viewport: { width: 1280, height: 900 }, extraHTTPHeaders: { "cf-access-jwt-assertion": await accessJwt(AUTHOR) } });
    pwPage = await pwContext.newPage();
  }, 120_000);

  afterAll(async () => {
    await Promise.all([ab("close"), pwContext?.close()]);
  });

  const ev = async (expression: string) => JSON.parse(await ab("eval", expression));
  const wait = (condition: string) => ab("wait", "--fn", condition);
  const rows = (n: number) => wait(`document.querySelectorAll('.hg-data-row').length === ${n}`);
  const mounted = (root: string) => wait(`document.getElementById('htmlgate-${root}-root')?.dataset.uiMounted === 'true'`);
  const button = (name: string) => ab("find", "role", "button", "click", "--name", name);
  const option = (name: string) => ab("find", "role", "option", "click", "--name", name);
  const filter = (label: string, text: string) => ab("find", "label", label, "fill", text);

  async function visit(path: string, root: string) {
    await ab("set", "viewport", "1280", "900");
    await ab("set", "media", "light");
    await ab("open", `${base}${path}`);
    await mounted(root);
    await wait(`document.querySelectorAll('.hg-data-row').length > 0`);
  }

  /** Server-side search over the 12 Shares, a row's tag as a filter, Reset, then pages of 10. */
  async function filtersAndPages(label: string) {
    await filter(label, "Browser Table Share");
    await rows(12);
    await ab("click", ".hg-row-tag");
    await rows(6);
    await button("Reset");
    await filter(label, "Browser Table Share");
    await rows(12);
    await ab("click", ".hg-size-trigger");
    await option("10");
    await rows(10);
    await button("Next");
    await rows(2);
    await button("Previous");
    await rows(10);
  }

  /** The column's separator moves with the arrow keys. */
  async function resizes(column: string, separator: string) {
    const width = () => ev(`Math.round(document.querySelector('th.hg-col-${column}').getBoundingClientRect().width)`);
    const before = await width();
    await ab("focus", `div[aria-label="Resize ${separator} column"]`);
    await ab("press", "ArrowRight");
    await ab("press", "ArrowRight");
    expect(await width()).toBeGreaterThan(before);
  }

  /** No WCAG 2.2 AA violation, light and dark at desktop width and at 320px, where nothing scrolls sideways. */
  async function accessible(board: string) {
    expect(await axeViolations(ab), `${board} light`).toEqual([]);
    await ab("set", "media", "dark");
    expect(await axeViolations(ab), `${board} dark`).toEqual([]);
    await ab("set", "media", "light");
    await ab("set", "viewport", "320", "640");
    await wait("document.getAnimations().length === 0");
    expect(await axeViolations(ab), `${board} 320px`).toEqual([]);
    const over = await ev(`[...document.querySelectorAll('*')].filter((e) => e.getBoundingClientRect().right > window.innerWidth + 1).slice(0, 6).map((e) => e.tagName + '.' + e.className)`);
    expect(await ev("document.documentElement.scrollWidth <= window.innerWidth"), JSON.stringify(over)).toBe(true);
  }

  /** The next search for "held" is not answered until release(), even after the board cancels it. */
  async function holdSearch() {
    await pwPage.goto(`${base}/`);
    await pwPage.locator(".hg-data-row").first().waitFor();
    await pwPage.evaluate(`(() => {
      const original = window.fetch;
      window.fetch = (url, init) => {
        if (new URL(String(url), location.href).searchParams.get('q') !== 'held') return original(url, init);
        window.heldSignal = init.signal;
        return new Promise((resolve) => {
          window.releaseHeld = () => resolve(Response.json({
            shares: [], allTags: [], filteredTotal: 0, total: 0, publicTotal: 0,
            pagination: { page: 1, pageSize: 50, totalPages: 1 },
          }));
        });
      };
    })()`);
    await pwPage.getByLabel("Filter shares").fill("held");
    await waitForExpr(pwPage, `typeof window.releaseHeld === 'function'`);
  }
  const release = () => pwPage.evaluate(`window.releaseHeld(); new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))`);
  const refused = (status: number, code: string) =>
    `new Response(JSON.stringify({ error: { code: "${code}", message: "x" } }), { status: ${status}, headers: { "content-type": "application/json" } })`;
  const firstTitle = () => pwPage.locator(".hg-share-title").first().textContent();

  test.each([401, 302, 503])("board handles HTTP %i without retaining expired results or breaking transient retries", async (status) => {
    await pwPage.goto(base + "/");
    await pwPage.locator(".hg-data-row").first().waitFor();
    await pwPage.evaluate(`(() => {
      const original = window.fetch;
      window.calls = 0;
      window.fetch = (...args) => ++window.calls === 1
        ? Promise.resolve(new Response(null, { status: ${status} }))
        : original(...args);
    })()`);
    await pwPage.getByLabel("Filter shares").fill("Browser Table Share 01");
    await waitForExpr(pwPage, `window.calls > 1 || document.querySelector('#htmlgate-boot') === null`);
    if (status === 503) {
      await waitForExpr(pwPage, `document.querySelectorAll('.hg-data-row').length === 1`);
      expect(await pwPage.locator(".hg-share-title").first().textContent()).toContain("Browser Table Share 01");
      return;
    }
    expect(await pwPage.evaluate(`window.calls`)).toBe(1);
    expect(await pwPage.evaluate(`document.querySelector('.hg-data-row, #htmlgate-boot') === null`)).toBe(true);
    await pwPage.getByText("Sign in again").click();
    await pwPage.locator(".hg-data-row").first().waitFor();
  }, 30_000);

  test("a superseded search stops downloading and cannot replace the latest result", async () => {
    await holdSearch();
    await pwPage.getByLabel("Filter shares").fill("Browser Table Share 01");
    await waitForExpr(pwPage, `document.querySelectorAll('.hg-data-row').length === 1`);
    expect(await pwPage.evaluate(`window.heldSignal.aborted`)).toBe(true);
    await release();
    expect(await firstTitle()).toContain("Browser Table Share 01");
  });

  test("a late response cannot replace a cached selection", async () => {
    await holdSearch();
    // Returning to the cached first query must still discard the held answer when it arrives.
    await pwPage.getByLabel("Filter shares").fill("");
    await waitForExpr(pwPage, `window.heldSignal.aborted === true`);
    const shown = await pwPage.locator(".hg-data-row").count();
    expect(shown).toBeGreaterThan(1);
    await release();
    expect(await pwPage.locator(".hg-data-row").count()).toBe(shown);
    expect(await firstTitle()).toContain("Browser Table Share");
  });

  test("Author home mounts the board with pagination, tag filter, grouping, column resizing, and version+date", async () => {
    await visit("/", "shares");
    const footer = await ab("get", "text", "footer.foot");
    expect(footer).toContain(`htmlgate ${VERSION}`);
    expect(footer).toContain(RELEASE_DATE);
    await filtersAndPages("Filter shares");

    // The portaled Group by listbox and Columns popover keep the focus order on Tab, Shift+Tab and Escape.
    const active = async () => JSON.parse(await ev(`JSON.stringify({ tag: document.activeElement?.tagName ?? '', label: document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent?.trim() ?? '' })`)) as { tag: string; label: string };
    const expanded = (selector: string) => ev(`document.querySelector('${selector}')?.getAttribute('aria-expanded')`);
    const open = async (selector: string) => {
      await ab("focus", selector);
      await ab("press", "Enter");
      await wait(`document.querySelector('${selector}')?.getAttribute('aria-expanded') === 'true'`);
    };
    const group = 'button[aria-label="Group by"]';
    await open(group);
    await ab("press", "Tab");
    expect((await active()).label).toContain("Columns");
    await open(group);
    await ab("press", "Shift+Tab");
    expect((await active()).label).toBe("Access");
    await open(group);
    await ab("press", "Escape");
    expect((await active()).label).toBe("Group by");

    await ab("focus", ".hg-columns-btn");
    await ab("press", "Tab");
    const next = await active();
    expect(next.tag).not.toBe("BODY");
    expect(next.label.length).toBeGreaterThan(0);
    await open(".hg-columns-btn");
    await ab("press", "Shift+Tab");
    await wait(`document.querySelector('.hg-columns-btn')?.getAttribute('aria-expanded') === 'false'`);
    expect((await active()).label).toBe("Group by");
    await open(".hg-columns-btn");
    for (let step = 0; step < 12 && (await expanded(".hg-columns-btn")) !== "false"; step++) await ab("press", "Tab");
    expect(await expanded(".hg-columns-btn")).toBe("false");
    expect(await active()).toEqual(next);

    await ab("click", group);
    await option("Primary tag");
    await wait(`document.querySelectorAll('.hg-group-row').length >= 2`);
    const before = await ev("document.querySelectorAll('.hg-data-row').length");
    await ab("click", ".hg-group-toggle");
    await wait(`document.querySelectorAll('.hg-data-row').length < ${before}`);
    await resizes("title", "Share");
    await accessible("home");
  }, 120_000);

  test("Share settings renders easy Email & Tag chip inputs with validation and persists via PATCH", async () => {
    await ab("set", "viewport", "1280", "900");
    await ab("open", `${base}/shares/${targetSlug}/settings`);
    await ab("wait", "--fn", `document.getElementById('htmlgate-settings-root')?.dataset.uiMounted === 'true'`);

    // Select Restricted mode via Radio card
    await ab("click", 'label.hg-mode-card:has([value="restricted"])');

    // Reject invalid email with visible inline error
    await ab("fill", "#settings-emails-input", "not-an-email");
    await ab("find", "role", "button", "click", "--name", "Add");
    await ab("wait", "--text", "Invalid email address");

    // Add two valid emails via comma-separated list
    await ab("fill", "#settings-emails-input", "Alice@Example.Test, bob@example.test");
    await ab("find", "role", "button", "click", "--name", "Add");
    await ab("wait", "--text", "alice@example.test");
    await ab("wait", "--text", "bob@example.test");

    // Remove one email chip
    await ab("click", 'button[aria-label="Remove bob@example.test"]');
    await ab("wait", "--fn", `!document.body.innerText.includes('bob@example.test')`);

    // Add a simple tag AND a key:value tag (no JSON!)
    await ab("fill", "#settings-tags-input", "urgent, owner:marcus");
    await ab("find", "role", "button", "click", "--name", "Add tag");
    await ab("wait", "--text", "urgent");
    await ab("wait", "--text", "marcus");

    // Save via PATCH
    await ab("find", "role", "button", "click", "--name", "Save settings");
    await ab("wait", "--text", "Settings saved.");

    // Verify persisted via backend API
    const persisted = (await call("GET", `/api/shares/${targetSlug}/settings`)).json as {
      visibility: string;
      emails: string[];
      tags: Record<string, string>;
    };
    expect(persisted.visibility).toBe("restricted");
    expect(persisted.emails).toEqual(["alice@example.test"]);
    expect(persisted.tags).toMatchObject({ urgent: "", owner: "marcus" });

    // Zero axe violations in light & dark mode
    expect(await axeViolations(ab), "settings light").toEqual([]);
    await ab("set", "media", "dark");
    await ab("set", "headers", JSON.stringify({ "cf-access-jwt-assertion": await accessJwt(AUTHOR) }));
    await ab("open", `${base}/shares/${targetSlug}/settings`);
    await ab("wait", "--fn", `document.getElementById('htmlgate-settings-root')?.dataset.uiMounted === 'true'`);
    expect(await axeViolations(ab), "settings dark").toEqual([]);

    // Two-session browser conflict: dirty draft keeps its original base.revision when another
    // session restricts the Share to Private before Save is clicked.
    await ab("set", "media", "light");
    await ab("fill", "#settings-emails-input", "carol@example.test");
    await ab("find", "role", "button", "click", "--name", "Add");
    await ab("wait", "--text", "carol@example.test");

    const cur = (await (await fetch(`${base}/ui/api/shares/${targetSlug}/settings`, await asPerson(AUTHOR))).json()) as any;
    const otherSession = await fetch(`${base}/ui/api/shares/${targetSlug}/settings`, await asPerson(AUTHOR, {
      method: "PATCH",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: JSON.stringify({ visibility: "private", emails: [], expectedRevision: cur.revision }),
    }));
    expect(otherSession.status).toBe(200);

    await ab("find", "role", "button", "click", "--name", "Save settings");
    const saveResult = ".hg-settings-form :is(.notice, .hg-notice-ok)";
    await ab("wait", "--fn", `Boolean(document.querySelector('${saveResult}')?.textContent)`);
    const noticeText = await ab("get", "text", saveResult);
    expect(noticeText).toContain("Settings changed in another tab or session");
    expect(noticeText).toContain("Load latest");

    // Share must remain Private and removed recipient stays denied
    const afterConflict = (await call("GET", `/api/shares/${targetSlug}/settings`)).json as {
      visibility: string;
      emails: string[];
    };
    expect(afterConflict.visibility).toBe("private");
    expect(afterConflict.emails).toEqual([]);
    expect((await fetch(`${base}/s/${targetSlug}`, await asPerson("alice@example.test"))).status).toBe(404);
    expect((await fetch(`${base}/s/${targetSlug}`, await asPerson("carol@example.test"))).status).toBe(404);

    // Explicit Load latest clears conflict and shows Private state with cleared draft
    await ab("find", "role", "button", "click", "--name", "Load latest");
    await ab("wait", "--fn", `!document.body.innerText.includes('Settings changed in another tab or session')`);
    await ab("wait", "--fn", `!document.body.innerText.includes('carol@example.test')`);
    expect(await ab("eval", `Boolean(document.querySelector('input[value="private"]')?.checked)`)).toBe("true");
  }, 120_000);

  test("Share settings clears private recipients and tags when save or reload hits 401/session_expired, and distinguishes stale_sign_in on reload", async () => {
    const expiredSlug = (await call("POST", "/api/shares", { title: "Settings Expiry Target", html: page("expiry") })).json.slug as string;
    await call("PATCH", `/api/shares/${expiredSlug}/settings`, { visibility: "restricted", emails: ["secret-recipient@example.test"], tags: { team: "legal" } });
    await pwPage.goto(`${base}/shares/${expiredSlug}/settings`);
    await waitForExpr(pwPage, `document.getElementById('htmlgate-settings-root')?.dataset.uiMounted === 'true'`);
    await pwPage.getByText("secret-recipient@example.test").waitFor();

    // 1) save() returns 401/session_expired -> clears private DOM and expires session
    await pwPage.evaluate(`(() => { window.fetch = () => Promise.resolve(${refused(401, "session_expired")}); })()`);
    await pwPage.locator("#settings-tags-input").fill("newtag");
    await pwPage.getByRole("button", { name: "Save settings" }).click();
    await pwPage.getByText("Session expired. Sign in again.").waitFor();
    expect(await pwPage.evaluate(`document.body.innerText.includes('secret-recipient@example.test')`)).toBe(false);
    expect(await pwPage.evaluate(`document.body.innerText.includes('legal')`)).toBe(false);

    // 2) handleReloadLatest() returns stale_sign_in -> shows distinct stale error (not generic saveError)
    await pwPage.goto(`${base}/shares/${expiredSlug}/settings`);
    await waitForExpr(pwPage, `document.getElementById('htmlgate-settings-root')?.dataset.uiMounted === 'true'`);
    await pwPage.evaluate(`(() => { window.__phase = "conflict"; window.fetch = () => window.__phase === "conflict" ? (window.__phase = "stale", Promise.resolve(${refused(409, "conflict")})) : Promise.resolve(${refused(403, "stale_sign_in")}); })()`);
    await pwPage.locator("#settings-tags-input").fill("edited");
    await pwPage.getByRole("button", { name: "Save settings" }).click();
    await pwPage.getByRole("button", { name: "Load latest" }).click();
    await pwPage.getByText(/revocation/i).waitFor();

    // 3) handleReloadLatest() returns 401/session_expired -> clears private DOM and expires session
    await pwPage.evaluate(`(() => { window.fetch = () => Promise.resolve(${refused(401, "session_expired")}); })()`);
    await pwPage.getByRole("button", { name: "Load latest" }).click();
    await pwPage.getByText("Session expired. Sign in again.").waitFor();
    expect(await pwPage.evaluate(`document.body.innerText.includes('secret-recipient@example.test')`)).toBe(false);
  }, 120_000);

  test("Metrics page mounts the board with pagination, tag filter, grouping, sorting, column resizing, and zero axe violations", async () => {
    await visit("/metrics", "metrics");
    await filtersAndPages("Filter metrics");
    await button("All time");
    await wait(`document.querySelector('th.hg-col-views_total')?.getAttribute('aria-sort') !== null`);
    await ab("click", 'button[aria-label="Group by"]');
    await option("30-day activity");
    await wait(`document.querySelectorAll('.hg-group-row').length >= 1`);
    await resizes("title", "Share");
    await accessible("metrics");
  }, 120_000);

  test("Tokens page mounts the board with search, status filter, grouping, column resizing, revoke popover, and zero axe violations", async () => {
    await mintToken("ui-table-revoke-target");
    await visit("/tokens", "tokens");
    await filter("Filter tokens", "ui-table-revoke-target");
    await rows(1);
    await resizes("name", "Token");

    // The popover's form posts to /tokens/:id/revoke and comes back to /tokens.
    await button("Revoke ui-table-revoke-target");
    await ab("wait", "--text", "Revoke this token?");
    await button("Confirm revoke");
    await wait(`document.getElementById('htmlgate-tokens-root')?.dataset.uiMounted === 'true' && !document.body.innerText.includes('Revoke this token?') && document.querySelectorAll('.hg-data-row.is-revoked').length >= 1`);

    await ab("wait", "--load", "networkidle");
    await ab("click", 'button[aria-label="Status"]');
    await wait(`document.querySelector('button[aria-label="Status"]')?.getAttribute('aria-expanded') === 'true'`);
    await option("Revoked");
    await filter("Filter tokens", "ui-table-revoke-target");
    await wait(`document.querySelectorAll('.hg-data-row.is-revoked').length === 1`);
    await button("Reset");
    await ab("click", 'button[aria-label="Group by"]');
    await option("Status");
    await wait(`document.querySelectorAll('.hg-group-row').length >= 1`);
    await accessible("tokens");
  }, 120_000);
});
