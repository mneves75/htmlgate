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
    const guestHeaders = { "cf-access-jwt-assertion": await accessJwt("secret-guest@example.test", { aud: "htmlgate-test-guests" }) };
    const guestAuthorHeaders = { "cf-access-jwt-assertion": await accessJwt(AUTHOR, { aud: "htmlgate-test-guests" }) };
    for (const path of ["/ui/api/shares", "/ui/api/tokens", `/ui/api/shares/${slugs[0]}/settings`]) {
      expect((await fetch(base + path)).status, `anon ${path}`).toBe(404);
      expect((await fetch(base + path, await asPerson(VIEWER))).status, `viewer ${path}`).toBe(404);
      expect((await fetch(base + path, { headers: guestHeaders })).status, `guest ${path}`).toBe(404);
      expect((await fetch(base + path, { headers: guestAuthorHeaders })).status, `guest-author ${path}`).toBe(404);
    }

    const listRes = await fetch(`${base}/ui/api/shares?page=1&pageSize=10&q=UI%20Board%20Item`, await asPerson(AUTHOR));
    expect(listRes.status).toBe(200);
    expect(listRes.headers.get("cache-control")).toBe("no-store");
    const listBody = await listRes.text();
    expect(listBody).not.toContain("secret-guest@example.test");
    const parsed = JSON.parse(listBody) as {
      shares: { slug: string; visibility: string; tags: Record<string, string> }[];
      filteredTotal: number;
      allTags: { key: string; value: string; count: number }[];
      pagination: { page: number; pageSize: number; totalPages: number };
    };
    expect(parsed.filteredTotal).toBe(12);
    expect(parsed.shares).toHaveLength(10);
    expect(parsed.pagination).toEqual({ page: 1, pageSize: 10, totalPages: 2 });
    expect(parsed.allTags.some((t) => t.key === "team" && t.value === "finance")).toBe(true);

    const page2 = await (await fetch(`${base}/ui/api/shares?page=2&pageSize=10&q=UI%20Board%20Item`, await asPerson(AUTHOR))).json() as {
      shares: { slug: string }[];
    };
    expect(page2.shares).toHaveLength(2);

    const byTag = await (await fetch(`${base}/ui/api/shares?q=UI%20Board%20Item&tag=team%3Dfinance`, await asPerson(AUTHOR))).json() as {
      filteredTotal: number;
      shares: { tags: Record<string, string> }[];
    };
    expect(byTag.filteredTotal).toBe(4);
    expect(byTag.shares.every((s) => s.tags.team === "finance")).toBe(true);

    const byVisibility = await (await fetch(`${base}/ui/api/shares?q=UI%20Board%20Item&visibility=restricted`, await asPerson(AUTHOR))).json() as {
      filteredTotal: number;
      shares: { slug: string; visibility: string }[];
    };
    expect(byVisibility.filteredTotal).toBe(1);
    expect(byVisibility.shares[0]?.slug).toBe(slugs[0]);

    const byTotalViews = await fetch(`${base}/ui/api/shares?q=UI%20Board%20Item&sortBy=views_total&sortDir=desc`, await asPerson(AUTHOR));
    expect(byTotalViews.status).toBe(200);

    // /ui/api/tokens returns Author tokens with filtering/pagination and never leaks token hashes or plaintext
    const tokRes = await fetch(`${base}/ui/api/tokens?page=1&pageSize=10&q=ui-api-test&status=active`, await asPerson(AUTHOR));
    expect(tokRes.status).toBe(200);
    expect(tokRes.headers.get("cache-control")).toBe("no-store");
    const tokRaw = await tokRes.text();
    expect(tokRaw).not.toContain("digest");
    expect(tokRaw).not.toContain("hg_");
    const tokJson = JSON.parse(tokRaw) as {
      tokens: { id: string; name: string; revoked_at: number | null }[];
      filteredTotal: number;
      activeTotal: number;
    };
    expect(tokJson.filteredTotal).toBeGreaterThanOrEqual(1);
    expect(tokJson.tokens.some((k) => k.name === "ui-api-test" && k.revoked_at === null)).toBe(true);

    // POST /tokens (minted plaintext token response) stays strictly zero-script (default-src 'none')
    const mintRes = await fetch(`${base}/tokens`, await asPerson(AUTHOR, {
      method: "POST",
      headers: { "sec-fetch-site": "same-origin" },
      body: new URLSearchParams({ name: "zero-script-mint-check" }),
    }));
    expect(mintRes.status).toBe(200);
    expect(mintRes.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(mintRes.headers.get("content-security-policy")).not.toContain("script-src");
    const mintBody = await mintRes.text();
    expect(mintBody).toContain('id="new-token"');
    expect(mintBody).not.toContain("<script");

    // Quoted comma/wildcard in If-None-Match must NOT return 304 (RFC 9110 §13.1.2)
    const homeHtml = await (await fetch(`${base}/`, await asPerson(AUTHOR))).text();
    const assetMatch = /href="(\/assets\/app\.[0-9a-f]+\.css)"/.exec(homeHtml);
    expect(assetMatch).not.toBeNull();
    const assetUrl = base + assetMatch![1]!;
    const assetRes = await fetch(assetUrl, await asPerson(AUTHOR));
    expect(assetRes.status).toBe(200);
    const assetEtag = assetRes.headers.get("etag")!;
    expect(assetEtag).toMatch(/^"[0-9a-f]+"$/);
    expect((await fetch(assetUrl, await asPerson(AUTHOR, { headers: { "if-none-match": '"previous,*,version"' } }))).status).toBe(200);
    expect((await fetch(assetUrl, await asPerson(AUTHOR, { headers: { "if-none-match": assetEtag } }))).status).toBe(304);
    expect((await fetch(assetUrl, await asPerson(AUTHOR, { headers: { "if-none-match": `W/${assetEtag}` } }))).status).toBe(304);
    expect((await fetch(assetUrl, await asPerson(AUTHOR, { headers: { "if-none-match": `"other,x", ${assetEtag}` } }))).status).toBe(304);
    expect((await fetch(assetUrl, await asPerson(AUTHOR, { headers: { "if-none-match": "*" } }))).status).toBe(304);
  });

  test("PATCH /ui/api/shares/:slug/settings enforces sameOrigin CSRF and revocation fence", async () => {
    const target = slugs[0]!;
    const path = `/ui/api/shares/${target}/settings`;
    const initialRes = await fetch(base + path, await asPerson(AUTHOR));
    expect(initialRes.status).toBe(200);
    const initialRev = ((await initialRes.json()) as any).revision as string;
    const body = JSON.stringify({
      visibility: "restricted",
      emails: ["alice@example.test"],
      tags: { team: "finance", status: "ok" },
      expectedRevision: initialRev,
    });

    // Cross-site request refused
    const crossSite = await fetch(base + path, await asPerson(AUTHOR, {
      method: "PATCH",
      headers: { "content-type": "application/json", "sec-fetch-site": "cross-site" },
      body,
    }));
    expect(crossSite.status).toBe(403);

    // Access change without expectedRevision is rejected with 400
    const missingRev = await fetch(base + path, await asPerson(AUTHOR, {
      method: "PATCH",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: JSON.stringify({ visibility: "restricted", emails: ["alice@example.test"] }),
    }));
    expect(missingRev.status).toBe(400);

    // Same-origin with expectedRevision succeeds and returns new revision
    const ok = await fetch(base + path, await asPerson(AUTHOR, {
      method: "PATCH",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body,
    }));
    expect(ok.status).toBe(200);
    const saved = (await ok.json()) as any;
    expect(saved.visibility).toBe("restricted");
    expect(saved.emails).toEqual(["alice@example.test"]);
    expect(saved.tags).toEqual({ team: "finance", status: "ok" });
    expect(typeof saved.revision).toBe("string");

    // Two-session conflict protection: Tab A holds stale revision from Public state,
    // Tab B changes Share to Private -> Tab A's stale access change gets 409 and Share stays Private;
    // Tab A's tag-only save succeeds without restoring Public or removed recipients.
    const pubSave = await fetch(base + path, await asPerson(AUTHOR, {
      method: "PATCH",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: JSON.stringify({ visibility: "public", expectedRevision: saved.revision }),
    }));
    expect(pubSave.status).toBe(200);
    const staleRev = ((await pubSave.json()) as any).revision as string;

    const privSave = await fetch(base + path, await asPerson(AUTHOR, {
      method: "PATCH",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: JSON.stringify({ visibility: "private", emails: [], expectedRevision: staleRev }),
    }));
    expect(privSave.status).toBe(200);
    const privRev = ((await privSave.json()) as any).revision as string;

    const conflictUi = await fetch(base + path, await asPerson(AUTHOR, {
      method: "PATCH",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: JSON.stringify({ visibility: "public", emails: ["alice@example.test"], expectedRevision: staleRev }),
    }));
    expect(conflictUi.status).toBe(409);

    const conflictSsr = await fetch(`${base}/shares/${target}/settings`, await asPerson(AUTHOR, {
      method: "POST",
      headers: { "sec-fetch-site": "same-origin" },
      body: new URLSearchParams({ visibility: "public", emails: "alice@example.test", tags: "{}", revision: staleRev }),
    }));
    expect(conflictSsr.status).toBe(409);

    // SSR POST without revision is rejected with 400
    const missingRevSsr = await fetch(`${base}/shares/${target}/settings`, await asPerson(AUTHOR, {
      method: "POST",
      headers: { "sec-fetch-site": "same-origin" },
      body: new URLSearchParams({ visibility: "public", emails: "", tags: "{}" }),
    }));
    expect(missingRevSsr.status).toBe(400);

    // Tag-only save succeeds without expectedRevision and without re-opening Private Share
    const tagOnly = await fetch(base + path, await asPerson(AUTHOR, {
      method: "PATCH",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: JSON.stringify({ tags: { team: "finance", reviewed: "yes" } }),
    }));
    expect(tagOnly.status).toBe(200);
    const afterTagOnly = (await tagOnly.json()) as any;
    expect(afterTagOnly.visibility).toBe("private");
    expect(afterTagOnly.emails).toEqual([]);
    expect(afterTagOnly.tags).toEqual({ team: "finance", reviewed: "yes" });
    expect(Number(afterTagOnly.revision)).toBeGreaterThan(Number(privRev));

    // Confirm Share remains Private to anonymous and removed recipient
    expect((await fetch(`${base}/p/${target}`)).status).toBe(404);
    expect((await fetch(`${base}/s/${target}`, await asPerson("alice@example.test"))).status).toBe(404);

    // Confirm /erase confirmation and error pages stay strictly zero-script even when Author has Shares
    const eraseConfirm = await fetch(`${base}/erase`, await asPerson(AUTHOR, {
      method: "POST",
      headers: { "sec-fetch-site": "same-origin" },
      body: new URLSearchParams({ share: target }),
    }));
    expect(eraseConfirm.status).toBe(200);
    expect(eraseConfirm.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(eraseConfirm.headers.get("content-security-policy")).not.toContain("script-src");
    expect(await eraseConfirm.text()).not.toContain("<script");

    // Stale sign-in after revoke-all refused
    await localSql(`INSERT INTO revocations (id, at) VALUES (1, ${Date.now() + 60_000}) ON CONFLICT(id) DO UPDATE SET at = excluded.at`);
    try {
      const stale = await fetch(base + path, await asPerson(AUTHOR, {
        method: "PATCH",
        headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
        body: JSON.stringify({ visibility: "public", emails: [], tags: {}, expectedRevision: afterTagOnly.revision }),
      }));
      expect(stale.status).toBe(403);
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
    await pwPage.goto(`${base}/`);
    await pwPage.locator(".hg-data-row").first().waitFor();
    // Deliberately finish an obsolete response even after the browser cancels it.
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
    await pwPage.getByLabel("Filter shares").fill("Browser Table Share 01");
    await waitForExpr(pwPage, `document.querySelectorAll('.hg-data-row').length === 1`);
    expect(await pwPage.evaluate(`window.heldSignal.aborted`)).toBe(true);
    await pwPage.evaluate(`window.releaseHeld(); new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))`);
    expect(await pwPage.locator(".hg-share-title").first().textContent()).toContain("Browser Table Share 01");
  });

  test("a late response cannot replace a cached selection", async () => {
    await pwPage.goto(`${base}/`);
    await pwPage.locator(".hg-data-row").first().waitFor();
    const initialCount = await pwPage.locator(".hg-data-row").count();
    expect(initialCount).toBeGreaterThan(1);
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
    // Returning to the cached initial query must bump seq so the late held response is ignored.
    await pwPage.getByLabel("Filter shares").fill("");
    await waitForExpr(pwPage, `window.heldSignal.aborted === true`);
    await pwPage.evaluate(`window.releaseHeld(); new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))`);
    expect(await pwPage.locator(".hg-data-row").count()).toBe(initialCount);
    expect(await pwPage.locator(".hg-share-title").first().textContent()).toContain("Browser Table Share");
  });

  test("Author home mounts the board with pagination, tag filter, grouping, column resizing, and version+date", async () => {
    await ab("open", `${base}/`);
    await ab("wait", "--fn", `document.getElementById('htmlgate-shares-root')?.dataset.uiMounted === 'true'`);
    await ab("wait", "--fn", `document.querySelectorAll('.hg-data-row').length > 0`);

    // Version + release date visible in footer
    const footText = await ab("get", "text", "footer.foot");
    expect(footText).toContain(`htmlgate ${VERSION}`);
    expect(footText).toContain(RELEASE_DATE);

    // Search filter narrows rows on the server
    await ab("find", "label", "Filter shares", "fill", "Browser Table Share");
    await ab("wait", "--fn", `document.querySelectorAll('.hg-data-row').length === 12`);

    // Click a row tag pill to filter by tag
    await ab("click", ".hg-row-tag");
    await ab("wait", "--fn", `document.querySelectorAll('.hg-data-row').length === 6`);

    // Clear filters via Reset button
    await ab("find", "role", "button", "click", "--name", "Reset");
    await ab("find", "label", "Filter shares", "fill", "Browser Table Share");
    await ab("wait", "--fn", `document.querySelectorAll('.hg-data-row').length === 12`);

    // Change page size to 10 and paginate to page 2
    await ab("click", ".hg-size-trigger");
    await ab("find", "role", "option", "click", "--name", "10");
    await ab("wait", "--fn", `document.querySelectorAll('.hg-data-row').length === 10`);
    await ab("find", "role", "button", "click", "--name", "Next");
    await ab("wait", "--fn", `document.querySelectorAll('.hg-data-row').length === 2`);
    await ab("find", "role", "button", "click", "--name", "Previous");
    await ab("wait", "--fn", `document.querySelectorAll('.hg-data-row').length === 10`);

    // Portaled Group by listbox preserves WCAG focus order on Tab / Shift+Tab / Escape
    await ab("focus", 'button[aria-label="Group by"]');
    await ab("press", "Enter");
    await ab("wait", "--fn", `document.querySelector('button[aria-label="Group by"]')?.getAttribute('aria-expanded') === 'true'`);
    await ab("press", "Tab");
    const afterTab = JSON.parse(await ab("eval", `document.activeElement?.textContent?.trim() ?? ''`)) as string;
    expect(afterTab).toContain("Columns");
    await ab("focus", 'button[aria-label="Group by"]');
    await ab("press", "Enter");
    await ab("wait", "--fn", `document.querySelector('button[aria-label="Group by"]')?.getAttribute('aria-expanded') === 'true'`);
    await ab("press", "Shift+Tab");
    const afterShiftTab = JSON.parse(await ab("eval", `document.activeElement?.getAttribute('aria-label') ?? ''`)) as string;
    expect(afterShiftTab).toBe("Access");
    await ab("focus", 'button[aria-label="Group by"]');
    await ab("press", "Enter");
    await ab("wait", "--fn", `document.querySelector('button[aria-label="Group by"]')?.getAttribute('aria-expanded') === 'true'`);
    await ab("press", "Escape");
    const afterEsc = JSON.parse(await ab("eval", `document.activeElement?.getAttribute('aria-label') ?? ''`)) as string;
    expect(afterEsc).toBe("Group by");

    // Portaled Columns dialog popover filters hidden checkbox inputs so Tab/Shift+Tab preserve focus order
    await ab("focus", ".hg-columns-btn");
    await ab("press", "Tab");
    const closedAfterColumnsTab = JSON.parse(await ab("eval", `JSON.stringify({ tag: document.activeElement?.tagName ?? '', label: document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent?.trim() ?? '' })`)) as string;
    const expectedNextAfterColumns = JSON.parse(closedAfterColumnsTab) as { tag: string; label: string };
    expect(expectedNextAfterColumns.tag).not.toBe("BODY");
    expect(expectedNextAfterColumns.label.length).toBeGreaterThan(0);

    await ab("focus", ".hg-columns-btn");
    await ab("press", "Enter");
    await ab("wait", "--fn", `document.querySelector('.hg-columns-btn')?.getAttribute('aria-expanded') === 'true'`);
    await ab("press", "Shift+Tab");
    await ab("wait", "--fn", `document.querySelector('.hg-columns-btn')?.getAttribute('aria-expanded') === 'false'`);
    const columnsShiftTab = JSON.parse(await ab("eval", `document.activeElement?.getAttribute('aria-label') ?? ''`)) as string;
    expect(columnsShiftTab).toBe("Group by");

    await ab("focus", ".hg-columns-btn");
    await ab("press", "Enter");
    await ab("wait", "--fn", `document.querySelector('.hg-columns-btn')?.getAttribute('aria-expanded') === 'true'`);
    for (let step = 0; step < 12; step++) {
      const expanded = JSON.parse(await ab("eval", `document.querySelector('.hg-columns-btn')?.getAttribute('aria-expanded')`)) as string;
      if (expanded === "false") break;
      await ab("press", "Tab");
    }
    const columnsExpandedAfterTab = JSON.parse(await ab("eval", `document.querySelector('.hg-columns-btn')?.getAttribute('aria-expanded')`)) as string;
    expect(columnsExpandedAfterTab).toBe("false");
    const columnsAfterTab = JSON.parse(await ab("eval", `JSON.stringify({ tag: document.activeElement?.tagName ?? '', label: document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent?.trim() ?? '' })`)) as string;
    expect(JSON.parse(columnsAfterTab)).toEqual(expectedNextAfterColumns);

    // Group by Primary tag and collapse/expand group row
    await ab("click", 'button[aria-label="Group by"]');
    await ab("find", "role", "option", "click", "--name", "Primary tag");
    await ab("wait", "--fn", `document.querySelectorAll('.hg-group-row').length >= 2`);
    const beforeCollapse = Number(await ab("eval", "document.querySelectorAll('.hg-data-row').length"));
    await ab("click", ".hg-group-toggle");
    await ab("wait", "--fn", `document.querySelectorAll('.hg-data-row').length < ${beforeCollapse}`);

    // Column resizing via keyboard on separator changes header width
    const beforeWidth = Number(await ab("eval", `Math.round(document.querySelector('th.hg-col-title').getBoundingClientRect().width)`));
    await ab("focus", 'div[aria-label="Resize Share column"]');
    await ab("press", "ArrowRight");
    await ab("press", "ArrowRight");
    const afterWidth = Number(await ab("eval", `Math.round(document.querySelector('th.hg-col-title').getBoundingClientRect().width)`));
    expect(afterWidth).toBeGreaterThan(beforeWidth);

    // Zero axe WCAG 2.2 AA violations on desktop & 320px mobile
    expect(await axeViolations(ab), "desktop redesigned home").toEqual([]);
    await ab("set", "viewport", "320", "640");
    await ab("wait", "--fn", "document.getAnimations().length === 0");
    expect(await axeViolations(ab), "320px redesigned home").toEqual([]);
    const overflow = await ab("eval", `JSON.stringify({ sw: document.documentElement.scrollWidth, iw: window.innerWidth, offenders: [...document.querySelectorAll('*')].filter((e) => e.getBoundingClientRect().right > window.innerWidth + 1).slice(0, 6).map((e) => ({ tag: e.tagName, cls: String(e.className), r: Math.round(e.getBoundingClientRect().right), w: Math.round(e.getBoundingClientRect().width) })) })`);
    const parsedOverflow = JSON.parse(JSON.parse(overflow)) as { sw: number; iw: number; offenders: unknown[] };
    expect(parsedOverflow.sw, JSON.stringify(parsedOverflow)).toBeLessThanOrEqual(parsedOverflow.iw);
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
    await pwPage.evaluate(`(() => { window.fetch = () => Promise.resolve(new Response(JSON.stringify({ error: { code: "session_expired", message: "expired" } }), { status: 401, headers: { "content-type": "application/json" } })); })()`);
    await pwPage.locator("#settings-tags-input").fill("newtag");
    await pwPage.getByRole("button", { name: "Save settings" }).click();
    await pwPage.getByText("Session expired. Sign in again.").waitFor();
    expect(await pwPage.evaluate(`document.body.innerText.includes('secret-recipient@example.test')`)).toBe(false);
    expect(await pwPage.evaluate(`document.body.innerText.includes('legal')`)).toBe(false);

    // 2) handleReloadLatest() returns stale_sign_in -> shows distinct stale error (not generic saveError)
    await pwPage.goto(`${base}/shares/${expiredSlug}/settings`);
    await waitForExpr(pwPage, `document.getElementById('htmlgate-settings-root')?.dataset.uiMounted === 'true'`);
    await pwPage.evaluate(`(() => { window.__phase = "conflict"; window.fetch = () => window.__phase === "conflict" ? (window.__phase = "stale", Promise.resolve(new Response(JSON.stringify({ error: { code: "conflict", message: "conflict" } }), { status: 409, headers: { "content-type": "application/json" } }))) : Promise.resolve(new Response(JSON.stringify({ error: { code: "stale_sign_in", message: "stale" } }), { status: 403, headers: { "content-type": "application/json" } })); })()`);
    await pwPage.locator("#settings-tags-input").fill("edited");
    await pwPage.getByRole("button", { name: "Save settings" }).click();
    await pwPage.getByRole("button", { name: "Load latest" }).click();
    await pwPage.getByText(/revocation/i).waitFor();

    // 3) handleReloadLatest() returns 401/session_expired -> clears private DOM and expires session
    await pwPage.evaluate(`(() => { window.fetch = () => Promise.resolve(new Response(JSON.stringify({ error: { code: "session_expired", message: "expired" } }), { status: 401, headers: { "content-type": "application/json" } })); })()`);
    await pwPage.getByRole("button", { name: "Load latest" }).click();
    await pwPage.getByText("Session expired. Sign in again.").waitFor();
    expect(await pwPage.evaluate(`document.body.innerText.includes('secret-recipient@example.test')`)).toBe(false);
  }, 120_000);

  test("Metrics page mounts the board with pagination, tag filter, grouping, sorting, column resizing, and zero axe violations", async () => {
    await ab("set", "viewport", "1280", "900");
    await ab("set", "media", "light");
    await ab("open", `${base}/metrics`);
    await ab("wait", "--fn", `document.getElementById('htmlgate-metrics-root')?.dataset.uiMounted === 'true'`);
    await ab("wait", "--fn", `document.querySelectorAll('.hg-data-row').length > 0`);

    // Search narrows rows
    await ab("find", "label", "Filter metrics", "fill", "Browser Table Share");
    await ab("wait", "--fn", `document.querySelectorAll('.hg-data-row').length === 12`);

    // Click a row tag pill to filter by tag
    await ab("click", ".hg-row-tag");
    await ab("wait", "--fn", `document.querySelectorAll('.hg-data-row').length === 6`);

    // Clear filters via Reset button
    await ab("find", "role", "button", "click", "--name", "Reset");
    await ab("find", "label", "Filter metrics", "fill", "Browser Table Share");
    await ab("wait", "--fn", `document.querySelectorAll('.hg-data-row').length === 12`);

    // Sort by All time views
    await ab("find", "role", "button", "click", "--name", "All time");
    await ab("wait", "--fn", `document.querySelector('th.hg-col-views_total')?.getAttribute('aria-sort') !== null`);

    // Paginate with page size 10
    await ab("click", ".hg-size-trigger");
    await ab("find", "role", "option", "click", "--name", "10");
    await ab("wait", "--fn", `document.querySelectorAll('.hg-data-row').length === 10`);
    await ab("find", "role", "button", "click", "--name", "Next");
    await ab("wait", "--fn", `document.querySelectorAll('.hg-data-row').length === 2`);
    await ab("find", "role", "button", "click", "--name", "Previous");
    await ab("wait", "--fn", `document.querySelectorAll('.hg-data-row').length === 10`);

    // Group by 30-day activity
    await ab("click", 'button[aria-label="Group by"]');
    await ab("find", "role", "option", "click", "--name", "30-day activity");
    await ab("wait", "--fn", `document.querySelectorAll('.hg-group-row').length >= 1`);

    // Column resizing via keyboard
    const beforeWidth = Number(await ab("eval", `Math.round(document.querySelector('th.hg-col-title').getBoundingClientRect().width)`));
    await ab("focus", 'div[aria-label="Resize Share column"]');
    await ab("press", "ArrowRight");
    await ab("press", "ArrowRight");
    const afterWidth = Number(await ab("eval", `Math.round(document.querySelector('th.hg-col-title').getBoundingClientRect().width)`));
    expect(afterWidth).toBeGreaterThan(beforeWidth);

    // Zero axe WCAG 2.2 AA violations on desktop light/dark & 320px mobile
    expect(await axeViolations(ab), "metrics desktop light").toEqual([]);
    await ab("set", "media", "dark");
    expect(await axeViolations(ab), "metrics desktop dark").toEqual([]);
    await ab("set", "media", "light");
    await ab("set", "viewport", "320", "640");
    await ab("wait", "--fn", "document.getAnimations().length === 0");
    expect(await axeViolations(ab), "metrics 320px").toEqual([]);
    const overflow = await ab("eval", `JSON.stringify({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })`);
    const parsedOverflow = JSON.parse(JSON.parse(overflow)) as { sw: number; iw: number };
    expect(parsedOverflow.sw).toBeLessThanOrEqual(parsedOverflow.iw);
  }, 120_000);

  test("Tokens page mounts the board with search, status filter, grouping, column resizing, revoke popover, and zero axe violations", async () => {
    // Ensure a dedicated token we can search and revoke via the redesigned UI
    await mintToken("ui-table-revoke-target");
    await ab("set", "viewport", "1280", "900");
    await ab("set", "media", "light");
    await ab("open", `${base}/tokens`);
    await ab("wait", "--fn", `document.getElementById('htmlgate-tokens-root')?.dataset.uiMounted === 'true'`);
    await ab("wait", "--fn", `document.querySelectorAll('.hg-data-row').length > 0`);

    // Search for the dedicated token
    await ab("find", "label", "Filter tokens", "fill", "ui-table-revoke-target");
    await ab("wait", "--fn", `document.querySelectorAll('.hg-data-row').length === 1`);

    // Column resizing via keyboard
    const beforeWidth = Number(await ab("eval", `Math.round(document.querySelector('th.hg-col-name').getBoundingClientRect().width)`));
    await ab("focus", 'div[aria-label="Resize Token column"]');
    await ab("press", "ArrowRight");
    await ab("press", "ArrowRight");
    const afterWidth = Number(await ab("eval", `Math.round(document.querySelector('th.hg-col-name').getBoundingClientRect().width)`));
    expect(afterWidth).toBeGreaterThan(beforeWidth);

    // Revoke via accessible Popover form (submits hardened POST /tokens/:id/revoke -> 303 /tokens)
    await ab("find", "role", "button", "click", "--name", "Revoke ui-table-revoke-target");
    await ab("wait", "--text", "Revoke this token?");
    await ab("find", "role", "button", "click", "--name", "Confirm revoke");
    await ab("wait", "--fn", `document.getElementById('htmlgate-tokens-root')?.dataset.uiMounted === 'true' && !document.body.innerText.includes('Revoke this token?') && document.querySelectorAll('.hg-data-row.is-revoked').length >= 1`);

    // Filter by Revoked status and group by Status
    await ab("wait", "--load", "networkidle");
    await ab("click", 'button[aria-label="Status"]');
    await ab("wait", "--fn", `document.querySelector('button[aria-label="Status"]')?.getAttribute('aria-expanded') === 'true'`);
    await ab("find", "role", "option", "click", "--name", "Revoked");
    await ab("find", "label", "Filter tokens", "fill", "ui-table-revoke-target");
    await ab("wait", "--fn", `document.querySelectorAll('.hg-data-row.is-revoked').length === 1`);

    await ab("find", "role", "button", "click", "--name", "Reset");
    await ab("click", 'button[aria-label="Group by"]');
    await ab("find", "role", "option", "click", "--name", "Status");
    await ab("wait", "--fn", `document.querySelectorAll('.hg-group-row').length >= 1`);

    // Zero axe WCAG 2.2 AA violations on desktop light/dark & 320px mobile
    expect(await axeViolations(ab), "tokens desktop light").toEqual([]);
    await ab("set", "media", "dark");
    expect(await axeViolations(ab), "tokens desktop dark").toEqual([]);
    await ab("set", "media", "light");
    await ab("set", "viewport", "320", "640");
    await ab("wait", "--fn", "document.getAnimations().length === 0");
    expect(await axeViolations(ab), "tokens 320px").toEqual([]);
    const overflow = await ab("eval", `JSON.stringify({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })`);
    const parsedOverflow = JSON.parse(JSON.parse(overflow)) as { sw: number; iw: number };
    expect(parsedOverflow.sw).toBeLessThanOrEqual(parsedOverflow.iw);
  }, 120_000);
});

test("the settings API refuses a revision past MAX_SAFE_INTEGER", async () => {
  const slug = (await api(await mintToken("revision"))("POST", "/api/shares", { title: "Rev", html: page("rev") })).json.slug as string;
  const r = await fetch(`${base}/ui/api/shares/${slug}/settings`, await asPerson(AUTHOR, {
    method: "PATCH", headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
    body: JSON.stringify({ visibility: "private", expectedRevision: "9999999999999999" }),
  }));
  expect(r.status).toBe(400);
});
