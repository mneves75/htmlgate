// The Author's boards: the Shares (/), their views (/metrics) and the tokens (/tokens). What a board is asked is in its
// address, the Worker answers with HTML, and the page's script only asks for the parts that change.
import * as fc from "fast-check";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import type { Page } from "playwright-core";
import { address, asked, board, BOARDS } from "../src/board";
import { RELEASE_DATE, VERSION } from "../src/version";
import { accessJwt, api, asPerson, base, mintToken, page as html, signedIn } from "./helpers";
import { AUTHOR, VIEWER } from "./instance";
import { axe, newPage, sideways, still, waitForExpr } from "./pw";

describe("what a board is asked", () => {
  const text = fc.array(fc.constantFrom("a", " ", "ç", "=", "&", "+", "%", "#", ":", '"', "{", "}"), { maxLength: 30 }).map((all) => all.join(""));
  const name = fc.constantFrom("q", "access", "status", "group", "hide", "tag", "untag", "size", "sort", "by", "page", "other");
  const value = fc.oneof(text, fc.constantFrom(
    "gated", "active", "tag", "publisher", "visibility", "updated_at", "title.asc", "views_recent.desc", "title.up", "title", "name", "10", "25", "50", "7", "2", "0", "-1", "1e3",
    "team", "team=", "team=design", "=x", "a b=c",
  ));

  test.each(["home", "metrics", "tokens"] as const)("%s: anything in its address is answered, and its own address asks the same again", async (which) => {
    const b = BOARDS.en[which] as typeof BOARDS.en.home;
    await fc.assert(fc.property(fc.array(fc.tuple(name, value), { maxLength: 25 }), (fields) => {
      const ask = asked(b, new URLSearchParams(fields));
      const own = address(b, ask);
      expect(asked(b, new URLSearchParams(own))).toEqual({ ...ask, over: false });
      expect(new URLSearchParams(own).getAll("tag")).toEqual(ask.tags);
      expect(own).not.toMatch(/=(?:&|$)|\bpage=1(?:&|$)|size=50/);
    }), { numRuns: 400 });
    expect(address(b, asked(b, new URLSearchParams()))).toBe("");
  });

  test("a heading sorts by its column, then the other way round, then not at all", () => {
    const b = BOARDS.en.home;
    const press = (by: string) => [1, 2, 3].reduce<string[]>((seen) => [...seen, address(b, asked(b, new URLSearchParams(`${seen.at(-1) ?? ""}&by=${by}`)))], []);
    expect(press("title")).toEqual(["sort=title.asc", "sort=title.desc", ""]);
    expect(press("views_recent")).toEqual(["sort=views_recent.desc", "sort=views_recent.asc", ""]);
    expect(press("updated_at")).toEqual(["sort=updated_at.asc", "", "sort=updated_at.asc"]);
    expect(press("changed_by_name")).toEqual(["", "", ""]);
  });

  test("buttons pressed before an answer came are taken one by one, in their order", () => {
    const b = BOARDS.en.home;
    const own = (query: string) => address(b, asked(b, new URLSearchParams(query)));
    expect([own("by=title&by=views_recent"), own("by=title&by=title"), own("sort=title.asc&by=title&by=title")]).toEqual(["sort=views_recent.desc", "sort=title.desc", ""]);
    expect([own("tag=a&tag=b&tag=c&untag=a&untag=c"), own("tag=a&untag=a&tag=a")]).toEqual(["tag=b", "tag=a"]);
  });

  test("a tag that nothing has any more can still be taken out of what is asked", () => {
    const shown = (query: string) => /<div class="hg-tag-filter-chips"( hidden)?>/.exec(board(BOARDS.en.metrics, asked(BOARDS.en.metrics, new URLSearchParams(query)), [], 0, [], true).s)![1];
    expect([shown(""), shown("tag=team%3Ddesign")]).toEqual([" hidden", undefined]);
  });
});

const slugs: string[] = [];
let secret = "";

beforeAll(async () => {
  secret = await mintToken("board-publisher");
  const call = api(secret);
  for (let i = 0; i < 12; i++) {
    const metadata = i % 3 === 0 ? { team: "finance", env: "prod" } : i % 3 === 1 ? { team: "design" } : { a: "1", b: "2", c: "3", d: "4", e: "5" };
    slugs.push((await call("POST", "/api/shares", { title: `Board item ${String(i + 1).padStart(2, "0")}`, html: html(`item ${i}`), metadata })).json.slug as string);
  }
  await call("PATCH", `/api/shares/${slugs[0]}/settings`, { visibility: "restricted", emails: ["secret-guest@example.test"] });
  await call("PATCH", `/api/shares/${slugs[1]}/settings`, { visibility: "private" });
  await call("PATCH", `/api/shares/${slugs[2]}/settings`, { visibility: "public" });
}, 120_000);

describe("a board's answer", () => {
  const ask = async (path: string, dest = "document") => {
    const res = await fetch(base + path, await asPerson(AUTHOR, { headers: { "sec-fetch-dest": dest } }));
    const body = await res.text();
    const titles = [...body.matchAll(/class="hg-share-title" href="[^"]*">([^<]*)</g)].map((m) => m[1]!);
    return { res, body, titles, status: /<p id="status"[^>]*>([^<]*)/.exec(body)?.[1] };
  };
  const post = async (path: string, fields: Record<string, string>) =>
    fetch(base + path, await asPerson(AUTHOR, { method: "POST", headers: { "sec-fetch-site": "same-origin" }, body: new URLSearchParams(fields) }));

  test("is for the Author alone, whole or in parts", async () => {
    const guest = async (email: string) => ({ "cf-access-jwt-assertion": await accessJwt(email, { aud: "htmlgate-test-guests" }) });
    const others = [{}, { "cf-access-jwt-assertion": await accessJwt(VIEWER) }, await guest("secret-guest@example.test"), await guest(AUTHOR)];
    for (const dest of ["document", "empty"]) {
      for (const who of others) {
        const headers = { ...who, "sec-fetch-dest": dest } as Record<string, string>;
        for (const path of ["/metrics", "/tokens", `/shares/${slugs[0]}/settings`]) expect((await fetch(base + path, { headers })).status, path).toBe(404);
        expect(await (await fetch(base, { headers })).text()).not.toMatch(/Board item|id="rows"/);
      }
    }
  });

  test("has the rows that match, page by page, and the last page for one past the end", async () => {
    const all = "q=board+item&size=10";
    expect(await ask(`/?${all}`)).toMatchObject({ status: "Showing 1–10 of 12", titles: expect.objectContaining({ length: 10 }) });
    expect(await ask(`/?${all}&page=2`)).toMatchObject({ status: "Showing 11–12 of 12", titles: ["Board item 02", "Board item 01"] });
    expect(await ask(`/?${all}&page=9`)).toMatchObject({ status: "Showing 11–12 of 12", titles: ["Board item 02", "Board item 01"] });
    expect(await ask("/?tag=team%3Dfinance&tag=env&sort=title.asc")).toMatchObject({ status: "Showing 1–4 of 4", titles: ["Board item 01", "Board item 04", "Board item 07", "Board item 10"] });
    expect(await ask("/metrics?access=restricted")).toMatchObject({ status: "Showing 1–1 of 1", titles: ["Board item 01"] });
    expect(await ask("/?q=nothing+has+this")).toMatchObject({ status: "0 shares", titles: [] });
    expect((await ask(`/?${Array.from({ length: 11 }, (_, i) => `tag=t${i}`).join("&")}`)).body).toContain("At most 10 tag filters at once.");
  });

  test("finds a text in either case, letters with an accent too", async () => {
    await api(secret)("POST", "/api/shares", { title: "Relatório de ÁREA", html: html("accents") });
    for (const q of ["área", "ÁREA", "RELATÓRIO"]) expect(await ask("/?" + new URLSearchParams({ q }).toString()), q).toMatchObject({ status: "Showing 1–1 of 1", titles: ["Relatório de ÁREA"] });
  });

  test("has no recipient's address, no digest and no token", async () => {
    for (const path of ["/", "/metrics", "/tokens"]) {
      const { res, body } = await ask(path);
      expect(res.headers.get("cache-control")).toBe("no-store, no-transform");
      expect(body).not.toMatch(new RegExp(`secret-guest|digest|${secret}`));
    }
    expect((await ask("/tokens?q=board-publisher&status=active")).body).toContain('<span class="hg-token-name">board-publisher</span>');
  });

  test("in parts is what the page has, under a policy that loads and runs nothing", async () => {
    for (const path of ["/?tag=team%3Ddesign&group=access", "/metrics?size=10&page=2", "/tokens?hide=status"]) {
      const [whole, parts] = [await ask(path), await ask(path, "empty")];
      expect(parts.res.headers.get("content-security-policy")).toBe("default-src 'none'; frame-ancestors 'none'");
      const each = parts.body.split(/(?=<\w+ id="(?:tags|status|pager|rows)" )/);
      expect(each.map((part) => /id="(\w+)"/.exec(part)![1])).toEqual(path.startsWith("/tokens") ? ["status", "pager", "rows"] : ["tags", "status", "pager", "rows"]);
      for (const part of each) expect(whole.body).toContain(part);
    }
  });

  test("runs no script beside a new token or a question that destroys", async () => {
    for (const [res, has] of [[await post("/tokens/new", { name: "no script here" }), 'id="new-token"'], [await post("/erase", { share: slugs[0]! }), 'name="confirm"']] as const) {
      expect(res.status).toBe(200);
      expect(res.headers.get("content-security-policy")).not.toContain("script-src");
      const body = await res.text();
      expect(body).toContain(has);
      expect(body).not.toContain("<script");
    }
  });
});

describe("a board in a browser", () => {
  let page: Page;
  beforeAll(async () => {
    page = await newPage({ ...(await signedIn(AUTHOR)), viewport: { width: 1280, height: 900 } });
  });
  afterEach(() => page.unrouteAll());

  const count = (selector: string) => page.locator(selector).filter({ visible: true }).count();
  const shows = (selector: string, n: number) => expect.poll(() => count(selector), { timeout: 10_000 }).toBe(n);
  const rows = (n: number) => shows(".hg-data-row", n);
  const button = (name: string | RegExp) => page.getByRole("button", { name, exact: true }).first();
  const focus = () => page.evaluate<string>("document.activeElement.id || document.activeElement.getAttribute('aria-label') || document.activeElement.textContent");
  const query = () => new URL(page.url()).search;
  const idle = () => waitForExpr(page, "!document.querySelector('[aria-busy=true]')");
  const valueNow = async (heading: string) => Number(await page.getByLabel(`Resize ${heading} column`).getAttribute("aria-valuenow"));
  const width = async (column: string) => Math.round((await page.locator(`th.hg-col-${column}`).boundingBox())!.width);

  /** No WCAG 2.2 AA violation in light and dark, and at 320 px, where nothing scrolls sideways either. */
  async function accessible() {
    expect(await axe(page), "light").toEqual([]);
    await page.emulateMedia({ colorScheme: "dark" });
    expect(await axe(page), "dark").toEqual([]);
    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize({ width: 320, height: 640 });
    await still(page);
    expect(await axe(page), "320 px").toEqual([]);
    expect(await sideways(page)).toBeNull();
    await page.setViewportSize({ width: 1280, height: 900 });
  }

  test.each([["/", "Filter shares"], ["/metrics", "Filter metrics"]])("%s: search, tags and pages change the rows and the address, which a reload keeps", async (path, label) => {
    await page.goto(base + path);
    expect(await page.locator("footer.foot").textContent()).toContain(`htmlgate ${VERSION} · ${RELEASE_DATE}`);
    await page.getByLabel(label).fill("board item");
    await rows(12);
    await button("team: finance").click();
    await rows(4);
    expect(query()).toBe("?q=board+item&tag=team%3Dfinance");
    await button("Remove tag filter team: finance").click();
    await rows(12);
    await page.getByLabel("Filter by tag…").selectOption("team=design");
    await rows(4);
    await page.getByRole("link", { name: "Reset" }).click();
    await page.getByLabel(label).fill("board item");
    await page.getByLabel("Rows").selectOption("10");
    await rows(10);
    await button("Next").click();
    await rows(2);
    // The pressed button has nowhere to go from here, so its neighbour takes the focus.
    expect(await focus()).toBe("previous");
    // A phone has no headings to press and no room for the page numbers.
    await page.setViewportSize({ width: 320, height: 640 });
    expect(await page.locator("#pager").ariaSnapshot()).toContain("Page 2 / 2");
    await page.getByLabel("Sort by").selectOption("title.asc");
    await rows(10);
    expect([query(), await page.locator(".hg-share-title").first().textContent()]).toEqual(["?q=board+item&size=10&sort=title.asc", "Board item 01"]);
    await page.getByLabel("Sort by").selectOption("");
    await button("Next").click();
    await rows(2);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.reload();
    await rows(2);
    await page.locator("#previous").press("Enter");
    await rows(10);
    expect(query()).toBe("?q=board+item&size=10");
  });

  test("groups fold, columns hide and widths hold, whatever is asked next", async () => {
    await page.goto(`${base}/?q=board+item`);
    await page.getByLabel("Group by").selectOption("tag");
    await shows(".hg-group-row", 3);
    await page.locator(".hg-group-toggle", { hasText: "team: design" }).click();
    await rows(8);
    expect(await count(".hg-resizer"), "one handle a heading").toBe(await count(".hg-th"));
    const before = await width("title");
    await page.getByLabel("Resize Share column").focus();
    for (const key of ["ArrowLeft", "ArrowLeft"]) await page.keyboard.press(key);
    expect(await width("title")).toBe(before - 40);
    await button("Share").click();
    await idle();
    expect([query(), await focus()]).toEqual(["?q=board+item&group=tag&sort=title.asc", "Share"]);
    await rows(8);
    expect(await width("title")).toBe(before - 40);
    const version = await width("latest_version");
    expect([await valueNow("Share"), await valueNow("Version")]).toEqual([before - 40, version]);
    await page.getByLabel("Resize Version column").press("ArrowRight");
    // The cards of a narrow window are as wide as it is, whatever the columns were set to.
    await page.setViewportSize({ width: 320, height: 640 });
    expect(await page.evaluate("document.querySelector('.hg-table').offsetWidth <= document.querySelector('.hg-table-wrap').clientWidth")).toBe(true);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.getByLabel("Resize Share column").press("Home");
    expect([await width("title"), await width("latest_version")], "only the one it is pressed on").toEqual([before, version + 20]);
    await page.getByLabel("Resize Version column").press("Home");
    expect([await width("title"), await width("latest_version"), await count(".is-sized")]).toEqual([before, version, 0]);
    expect(await valueNow("Version")).toBe(version);
    await button("Columns").click();
    await page.getByRole("checkbox", { name: "Updated" }).check();
    await shows("th.hg-col-updated_at", 0);
    // The rest of a row's tags open in place, and the first of them takes the focus.
    await page.keyboard.press("Escape");
    await button("Show 2 more tags").click();
    expect(await focus()).toBe("d: 4");
    await accessible();
  });

  test("what is asked while an answer is on its way adds to it, whatever the page still shows", async () => {
    const ways = async (path: string, act: () => Promise<void>) => {
      await page.goto(base + path);
      let release = () => {};
      const held = new Promise<void>((done) => { release = done; });
      await page.route(/\?/, async (route) => { await held; await route.continue().catch(() => {}); });
      await act();
      release();
      await idle();
      await page.unrouteAll({ behavior: "wait" });
      return query();
    };
    expect(await ways("/metrics?q=board+item", async () => {
      await button("Share").click();
      await button("30 days").click();
    })).toBe("?q=board+item&sort=views_recent.desc");
    expect(await ways("/?tag=team%3Dfinance&tag=env", async () => {
      await button("Remove tag filter team: finance").click();
      await button("Remove tag filter env").click();
    })).toBe("");
    const pick = page.getByLabel("Filter by tag…");
    expect(await ways("/?q=board+item", async () => {
      await pick.selectOption("team=finance");
      await pick.selectOption("env=prod");
    })).toBe("?q=board+item&tag=team%3Dfinance&tag=env%3Dprod");
    // The order chosen last is the one that holds: a heading's, and then the list's that a phone has instead.
    expect(await ways("/metrics?q=board+item", async () => {
      await button("Share").click();
      await page.setViewportSize({ width: 320, height: 640 });
      await page.getByLabel("Sort by").selectOption("views_recent.desc");
    })).toBe("?q=board+item&sort=views_recent.desc");
    await page.setViewportSize({ width: 1280, height: 900 });
    // Another look keeps the page that is coming, and the first one when the rows that are coming are others.
    expect(await ways("/?q=board+item&size=10", async () => {
      await button("Next").click();
      await page.getByLabel("Group by").selectOption("tag");
    })).toBe("?q=board+item&group=tag&size=10&page=2");
    expect(await ways("/?q=board+item&size=10&page=2", async () => {
      await page.getByLabel("Access").selectOption("gated");
      await page.getByLabel("Group by").selectOption("tag");
    })).toBe("?q=board+item&access=gated&group=tag&size=10");
    // Next twice is two pages on; the Worker answers one past the end with the last.
    const third = page.waitForRequest(/page=3/);
    expect(await ways("/?q=board+item&size=10", async () => {
      await button("Next").click();
      await button("Next").click();
    })).toBe("?q=board+item&size=10&page=2");
    await third;
  });

  test("a press that an answer comes in the middle of still counts, and the answer waits a second for it at most", async () => {
    await page.goto(`${base}/?q=board+item&size=10`);
    const pages: (string | null)[] = [];
    let release = () => {};
    const held = new Promise<void>((done) => { release = done; });
    await page.route(/page=/, async (route) => {
      const asks = new URL(route.request().url()).searchParams.get("page");
      pages.push(asks);
      if (asks === "2") await held;
      await route.continue();
    });
    await button("Next").click();
    await page.mouse.down();
    const came = page.waitForResponse(/page=2/);
    release();
    await (await came).finished();
    // Long enough for the page to have shown it.
    await page.waitForTimeout(150);
    await page.mouse.up();
    await expect.poll(() => pages).toEqual(["2", "3"]);
    await rows(2);

    // Nothing tells the end of some presses, like one that opens the browser's own menu.
    await page.locator(".hg-board-status").hover();
    await page.mouse.down();
    await page.getByLabel("Filter shares").evaluate((el) => {
      (el as unknown as { value: string }).value = "board item 01";
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await expect.poll(() => count(".hg-data-row"), { timeout: 4000 }).toBe(1);
    await page.mouse.up();
  });

  test("a newer question cancels the one before it", async () => {
    await page.goto(base);
    let release = () => {};
    const held = new Promise<void>((done) => { release = done; });
    await page.route(/q=held/, () => {});
    await page.route(/q=board/, async (route) => { await held; await route.continue(); });
    const cancelled = page.waitForEvent("requestfailed", (r) => r.url().endsWith("q=held"));
    const search = page.getByLabel("Filter shares");
    await search.fill("held");
    await page.waitForRequest(/q=held/);
    await search.fill("board item 01");
    await cancelled;
    // The end of the old question is not a failure, nor the end of the new one.
    expect([await count("#failed"), await page.locator("[aria-busy=true]").count()]).toEqual([0, 1]);
    release();
    await rows(1);
    expect(await page.locator(".hg-share-title").textContent()).toBe("Board item 01");
  });

  test("a read that fails is tried again by itself, and then by hand, with the rows still there", async () => {
    await page.goto(base);
    let failing = 1;
    await page.route(/\?q=/, (route) => (failing-- > 0 ? route.fulfill({ status: 503 }) : route.continue()));
    await page.getByLabel("Filter shares").fill("board item 0");
    await rows(9);
    failing = 2;
    await page.getByLabel("Filter shares").fill("board item 1");
    await button("Retry").click();
    await rows(3);
    expect(await count("#failed")).toBe(0);
  });

  test("once signed out, the next question leaves the page and all it showed", async () => {
    await page.goto(base);
    await page.route(/\?q=/, (route) => (route.request().isNavigationRequest()
      ? route.fulfill({ contentType: "text/html", body: "<h1>Sign in</h1>" })
      : route.fulfill({ status: 302, headers: { location: "https://login.example.com/" } })));
    await page.getByLabel("Filter shares").fill("board");
    await expect.poll(() => page.locator("body").innerText(), { timeout: 10_000 }).toBe("Sign in");
    expect(query()).toBe("?q=board");
  });

  test("/tokens filters by state and groups by it", async () => {
    await page.goto(`${base}/tokens?q=board-publisher`);
    const status = page.getByRole("combobox", { name: "Status" });
    await status.selectOption("revoked");
    await shows(".hg-empty-board", 1);
    await status.selectOption("active");
    await page.getByLabel("Group by").selectOption("status");
    await shows(".hg-group-row", 1);
    await rows(1);
    await accessible();
  });

  test("works with no script: its form is all it needs, and nothing that needs the script is offered", async () => {
    const plain = await newPage({ ...(await signedIn(AUTHOR)), javaScriptEnabled: false });
    await plain.goto(base);
    await plain.getByLabel("Filter shares").fill("board item");
    await plain.getByLabel("Access").selectOption("private");
    await plain.getByRole("button", { name: "Apply" }).click();
    expect(await plain.locator(".hg-share-title").allTextContents()).toEqual(["Board item 02"]);
    await plain.goto(`${base}/?q=board+item&group=tag&size=10`);
    expect(await plain.locator(".hg-group-row").count()).toBeGreaterThan(1);
    expect(await plain.locator(".hg-group-row").getByRole("button").count()).toBe(0);
    await plain.getByRole("button", { name: "Next" }).click();
    expect(await plain.locator(".hg-data-row").count()).toBe(2);
    await plain.getByRole("button", { name: "Share", exact: true }).click();
    expect(await plain.locator(".hg-share-title").first().textContent()).toBe("Board item 01");
    expect(await plain.locator(".hg-row-more, .hg-resizer").filter({ visible: true }).count()).toBe(0);
    expect(await plain.locator(".hg-data-row", { hasText: "Board item 03" }).getByRole("group", { name: "Tags" }).getByRole("button").count()).toBe(5);
  });
});
