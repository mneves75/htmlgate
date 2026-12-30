// The browser the page tests drive: one Chrome per test file through playwright-core, one context per session.
// Prefers the Chrome for Testing binary cached by agent-browser (matches CI), falling back to system Chrome.
import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll } from "vitest";

function findCachedChrome(): string | undefined {
  const root = join(homedir(), ".agent-browser", "browsers");
  let dirs: string[];
  try {
    dirs = readdirSync(root).sort().reverse();
  } catch {
    return undefined;
  }
  const candidates = [
    ["Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"],
    ["chrome"],
  ];
  for (const dir of dirs) {
    for (const parts of candidates) {
      const full = join(root, dir, ...parts);
      try {
        // Verify readable/executable path without following broken entries
        if (readdirSync(join(root, dir, ...parts.slice(0, -1))).includes(parts.at(-1)!)) return full;
      } catch {}
    }
  }
  return undefined;
}

/** A browser of the caller's own, which the caller closes. */
export const launchTestBrowser = (): Promise<Browser> => {
  const executablePath = findCachedChrome();
  return chromium.launch(executablePath ? { executablePath } : { channel: "chrome" });
};

let shared: Promise<Browser> | undefined;

/** This file's one browser, closed when the file ends. Sessions stay apart in their own contexts. */
export const sharedBrowser = (): Promise<Browser> => (shared ??= launchTestBrowser());
afterAll(async () => (await shared)?.close());

/** Polls a JS expression via page.evaluate (CDP Runtime.evaluate), bypassing strict CSP without 'unsafe-eval'. */
export async function waitForExpr(page: Page, expr: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      if (await page.evaluate(expr)) return;
    } catch (e) {
      // Transient execution-context destruction during navigation is expected while polling.
      if (Date.now() > deadline) throw e;
    }
    if (Date.now() > deadline) throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${expr}`);
    await page.waitForTimeout(25);
  }
}

/**
 * One browser session driven by `agent-browser`'s command words, so a test reads as it would at a shell:
 * ab("open", url), ab("find", "role", "button", "click", "--name", "Save"). `eval` answers with JSON.
 */
export function abSession(): (...args: string[]) => Promise<string> {
  let opened: Promise<Page> | undefined;
  const current = () => (opened ??= sharedBrowser().then(async (browser) => {
    const context = await browser.newContext();
    context.setDefaultTimeout(30_000);
    return context.newPage();
  }));

  return async (...args) => {
    const [command, a = "", b = "", c = "", d = "", e = ""] = args;
    const unknown = () => new Error(`unknown browser command: ${args.join(" ")}`);
    if (command === "close") {
      const page = await opened;
      opened = undefined;
      await page?.context().close();
      return "";
    }
    const page = await current();
    switch (command) {
      case "open": await page.goto(a); return "";
      case "set":
        if (a === "viewport") await page.setViewportSize({ width: Number(b), height: Number(c) });
        else if (a === "media") await page.emulateMedia({ colorScheme: b as "light" | "dark" });
        else if (a === "headers") await page.context().setExtraHTTPHeaders(JSON.parse(b));
        else throw unknown();
        return "";
      case "eval": return JSON.stringify(await page.evaluate(a)) ?? "null";
      case "wait":
        if (a === "--fn") await waitForExpr(page, b, 30_000);
        else if (a === "--text") await page.getByText(b).first().waitFor();
        else if (a === "--load") await page.waitForLoadState(b as "load" | "networkidle");
        else await page.waitForSelector(a);
        return "";
      case "get":
        if (a === "url") return page.url();
        if (a === "text") return (await page.locator(b).innerText()).trim();
        throw unknown();
      case "find":
        if (a === "label" && c === "fill") await page.getByLabel(b).fill(d);
        else if (a === "role" && c === "click" && d === "--name") await page.getByRole(b as "button" | "link", { name: e, exact: true }).click();
        else throw unknown();
        return "";
      case "click": await page.click(a); return "";
      case "focus": await page.focus(a); return "";
      case "fill": await page.fill(a, b); return "";
      case "press": await page.keyboard.press(a); return "";
      // axe-core in every frame, merged without page messaging; CDP injects it, so the page's CSP does not apply.
      case "a11y": {
        const tags = args[args.indexOf("--tags") + 1]!.split(",");
        // A frame that cannot run scripts would never answer; that is no report, not a pass.
        let timer: NodeJS.Timeout | undefined;
        const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("axe audit gave no report in 30 s")), 30_000); });
        try {
          return JSON.stringify(await Promise.race([new AxeBuilder({ page }).withTags(tags).analyze(), late]));
        } finally {
          clearTimeout(timer);
        }
      }
      default: throw unknown();
    }
  };
}
