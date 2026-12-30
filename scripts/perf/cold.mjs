// Local synthetic pages only. Do not record URLs, cookies, request headers or user content.
import { chromium } from "playwright-core";

function observe() {
  const probe = window.probe = { phase: "load", shifts: [], lcp: 0 };
  new PerformanceObserver(list => {
    for (const e of list.getEntries()) probe.shifts.push({
      at: Math.round(e.startTime), phase: probe.phase, input: e.hadRecentInput, value: e.value,
      sources: e.sources.map(({ node, previousRect: a, currentRect: b }) =>
        [node?.id || node?.className || node?.nodeName, a.x, a.y, b.x, b.y]),
    });
  }).observe({ type: "layout-shift", buffered: true });
  new PerformanceObserver(list => {
    probe.lcp = Math.round(list.getEntries().at(-1).startTime);
  }).observe({ type: "largest-contentful-paint", buffered: true });
  const snapshot = () => Object.fromEntries([...document.querySelectorAll(
    ".hg-toolbar,.hg-board-status,.board,.hg-table-wrap,.hg-pager,.settings-danger,.hg-settings-form,.foot"
  )].map(el => [el.classList[0], [el.offsetTop, el.offsetHeight]]));
  document.addEventListener("readystatechange", () => {
    if (document.readyState === "interactive") probe.initial = snapshot();
  });
  probe.snapshot = snapshot;
}

async function interact(page, name) {
  const phase = value => page.evaluate(value => { window.probe.phase = value; }, value);
  if (["home", "metrics", "tokens"].includes(name)) {
    const search = page.locator("input[type=search]").first();
    await phase("search");
    await search.fill("no-such-report");
    await page.locator(".hg-empty-board").waitFor();
    await phase("clear");
    await search.fill("");
    await page.locator(".hg-table").waitFor();
    await phase("columns");
    await page.locator(".hg-columns-btn").click();
    await page.keyboard.press("Escape");
    const sort = page.locator(".hg-sort-btn").first();
    if (await sort.isVisible()) {
      await phase("sort");
      await sort.click();
    }
  } else if (name === "share settings") {
    await phase("invalid email");
    await page.locator("#settings-emails-input").fill("invalid");
    await page.locator("#settings-emails-input").press("Enter");
    await phase("edit");
    await page.locator("#settings-emails-input").fill("");
    await page.locator("#settings-tags-input").fill(page.viewportSize().width < 600 ? "team:demo" : "team:design");
    await phase("save");
    await page.locator(".hg-settings-form button[type=submit]").click();
    await page.locator(".hg-notice-ok").waitFor();
  } else if (name === "failed read") {
    const pagerTop = () => page.locator(".hg-pager").evaluate(el => el.getBoundingClientRect().top);
    const search = page.locator("input[type=search]").first();
    const before = await pagerTop();
    let attempts = 0;
    await page.route("**/ui/api/shares?*", route => ++attempts <= 2
      ? route.fulfill({ status: 503, json: { error: { message: "Unavailable" } } })
      : route.continue());
    await phase("failed read");
    await search.fill("Revised report");
    const retry = page.locator(".hg-query-error button");
    await retry.waitFor();
    const failed = await pagerTop();
    await phase("manual retry");
    await retry.click();
    await page.locator(".hg-data-row:only-child").waitFor();
    if (attempts !== 3 || before !== failed || before !== await pagerTop()) throw Error("Retry changed pager position or attempt count");
  } else if (name.startsWith("viewer (")) {
    const stable = await page.locator(".bar .meta").evaluate(meta => {
      const trailing = [...meta.children].slice(3);
      const full = meta.getBoundingClientRect().left;
      trailing.forEach(el => el.remove());
      const partial = meta.getBoundingClientRect().left;
      meta.append(...trailing);
      return full === partial;
    });
    if (!stable) throw Error("Viewer toolbar moved when its actions arrived");
    return;
  } else if (name === "version picker") {
    await phase("versions");
    await page.locator("details.versions summary").click();
    await page.locator("details.versions li:nth-child(2)").waitFor();
  } else if (name === "confirm") {
    await page.locator(".settings-danger button[type=submit]").click();
    await page.locator("#erase-check").waitFor();
  } else if (name === "invalid erase") {
    await page.locator("#erase-share").fill("invalid");
    await page.locator('form.create[action="/erase"] button').click();
    await page.locator('[role="alert"]').waitFor();
    // Recreate a network chunk boundary just before the Settings link without painting the partial row.
    const stable = await page.locator("tr.hg-data-row").first().evaluate(row => {
      const badge = row.querySelector(".hg-col-visibility .state");
      const link = row.querySelector('.hg-col-title a[href$="/settings"]');
      const full = badge.getBoundingClientRect().top;
      const parent = link.parentElement;
      link.remove();
      const partial = badge.getBoundingClientRect().top;
      parent.append(link);
      return full === partial;
    });
    if (!stable) throw Error("Share status moved when the Settings link arrived");
  } else if (name === "new token") {
    await page.locator("#name").fill("sample");
    await page.locator('form.create[action="/tokens"] button').click();
    await page.locator("#new-token").waitFor();
  } else if (name.startsWith("landing")) {
    await phase("faq");
    const question = page.locator("details:not(.film-picker) summary").first();
    await question.click();
    await question.click();
  } else return;
  await page.waitForTimeout(900);
}

export async function cold(base, pages, headers) {
  if (new URL(base).hostname !== "127.0.0.1") throw Error("Cold probe requires local fixtures");
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    for (const width of [375, 1280]) {
      for (const [name, path, expected] of pages) {
        const page = await browser.newPage({ viewport: { width, height: 844 }, extraHTTPHeaders: headers });
        page.setDefaultTimeout(12000);
        const errors = [];
        page.on("pageerror", e => errors.push(e.name));
        const cdp = await page.context().newCDPSession(page);
        await cdp.send("Network.enable");
        await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
        await cdp.send("Network.emulateNetworkConditions", {
          offline: false, latency: 150, downloadThroughput: 200000, uploadThroughput: 93750,
        });
        await page.addInitScript(observe);
        if (name.startsWith("print ")) await page.addInitScript(() => { window.print = () => {}; });
        const requests = [];
        page.on("requestfinished", request => requests.push(request.sizes()));
        const response = await page.goto(base + path);
        if (response.status() !== expected) throw Error(name + ": HTTP " + response.status());
        await page.waitForTimeout(650);
        const load = await page.evaluate(() => {
          const nav = performance.getEntriesByType("navigation")[0];
          return { ttfb: Math.round(nav.responseStart), load: Math.round(nav.loadEventEnd),
            lcp: window.probe.lcp, initial: window.probe.initial, mounted: window.probe.snapshot(),
            overflow: document.documentElement.scrollWidth - innerWidth };
        });
        const sizes = async () => (await Promise.all(requests)).reduce((sum, r) => ({
          sent: sum.sent + r.requestHeadersSize + r.requestBodySize,
          received: sum.received + r.responseHeadersSize + r.responseBodySize,
        }), { sent: 0, received: 0 });
        const wire = await sizes();
        const original = await page.evaluate(() => window.probe.shifts);
        try {
          await interact(page, name);
        } catch (error) {
          errors.push(error.message.split("\n")[0]);
        }
        const postOverflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        const shifts = await page.evaluate(() => window.probe.shifts);
        if (page.url() !== base + path) {
          shifts.forEach(s => s.phase = "response");
          shifts.unshift(...original);
        }
        console.log(JSON.stringify({ name, width, ...load, postOverflow, wire, total: await sizes(), shifts, errors }));
        await page.close();
        if (errors.length || load.overflow || postOverflow || shifts.some(s => !s.input && s.value > 0)) process.exitCode = 1;
      }
    }
  } finally {
    await browser.close();
  }
  return 0;
}
