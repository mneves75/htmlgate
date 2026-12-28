// Shared persistent playwright-core launcher for non-axe browser tests.
// Prefers the Chrome for Testing binary cached by agent-browser (matches macos-15 CI), falling back to system Chrome.
import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser } from "playwright-core";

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

export async function launchTestBrowser(): Promise<Browser> {
  const executablePath = findCachedChrome();
  return executablePath
    ? chromium.launch({ executablePath })
    : chromium.launch({ channel: "chrome" });
}

/** Polls a JS expression via page.evaluate (CDP Runtime.evaluate), bypassing strict CSP without 'unsafe-eval'. */
export async function waitForExpr(page: import("playwright-core").Page, expr: string, timeoutMs = 15_000): Promise<void> {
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
