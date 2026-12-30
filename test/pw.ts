// The browser the page tests drive: one Chrome per test file through playwright-core, one context per page.
// Prefers the Chrome for Testing binary cached by agent-browser (matches CI), falling back to system Chrome.
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { chromium, type Browser, type BrowserContextOptions, type Page } from "playwright-core";
import { afterAll } from "vitest";

function cachedChrome(): string | undefined {
  const root = join(homedir(), ".agent-browser", "browsers");
  if (!existsSync(root)) return undefined;
  const inside = ["Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing", "chrome"];
  return readdirSync(root).sort().reverse().flatMap((dir) => inside.map((path) => join(root, dir, path))).find(existsSync);
}

/** A browser of the caller's own, which the caller closes. */
export const launchTestBrowser = (): Promise<Browser> => {
  const executablePath = cachedChrome();
  return chromium.launch(executablePath ? { executablePath } : { channel: "chrome" });
};

let shared: Promise<Browser> | undefined;
afterAll(async () => (await shared)?.close());

/** A page in a context of its own, in this file's one browser. Both close when the file ends. */
export async function newPage(options: BrowserContextOptions = {}): Promise<Page> {
  const context = await (await (shared ??= launchTestBrowser())).newContext(options);
  context.setDefaultTimeout(30_000);
  return context.newPage();
}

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

/** Loaded, with no transition running: a click during one from page to page lands on what covers them. */
export const still = (page: Page) => waitForExpr(page, "document.readyState === 'complete' && document.getAnimations().length === 0");

/** What axe finds against WCAG 2.2 A and AA, in every frame. An audit that ran no rule is an error, never a pass. */
export async function axe(page: Page): Promise<string[]> {
  const { passes, violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  if (passes.length === 0) throw new Error("axe ran no rule");
  return violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

/** Null when the page fits, or what a person would have to scroll sideways to see. */
export const sideways = (page: Page) => page.evaluate<string | null>(`document.documentElement.scrollWidth <= innerWidth ? null
  : [...document.querySelectorAll("*")].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).slice(0, 6).map((e) => e.tagName + "." + e.className).join(" ")`);
