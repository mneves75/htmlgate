import { afterAll, beforeAll, expect, test } from "vitest";
import type { Browser, Page } from "playwright-core";
import { launchTestBrowser, waitForExpr } from "./pw";
import { AUTHOR, PAGE, startInstance, stopAccess, type Instance } from "./reviewer-beta10-harness";

let instance: Instance | undefined;
let server: Awaited<ReturnType<Instance["listen"]>> | undefined;
let browser: Browser | undefined;
let page: Page | undefined;
let settingsPath: string;

beforeAll(async () => {
  instance = await startInstance();
  const created = await instance.api("POST", "/api/shares", { html: PAGE, title: "Theme fixture" });
  expect(created.status).toBe(201);
  settingsPath = `/shares/${created.json.slug}/settings`;
  const headers = { "cf-access-jwt-assertion": await instance.jwt(AUTHOR) };
  server = await instance.listen();
  browser = await launchTestBrowser();
  const context = await browser.newContext({ extraHTTPHeaders: headers, colorScheme: "light" });
  page = await context.newPage();
});

afterAll(async () => {
  try {
    await browser?.close();
  } finally {
    await server?.close();
    instance?.fake.sqlite.close();
    await stopAccess();
  }
});

const controls = [
  { route: "metrics", selector: ".hg-select-trigger", transitions: ["border-color", "transform"] },
  { route: "tokens", selector: ".hg-select-trigger", transitions: ["border-color", "transform"] },
  { route: "settings", selector: ".hg-btn-secondary", transitions: ["border-color", "transform"] },
  { route: "settings", selector: ".hg-mode-card", transitions: ["border-color"] },
  { route: "settings", selector: "button.danger", transitions: ["transform"] },
];

test.each(controls)("$route $selector switches colors together in both system theme directions", async ({ route, selector, transitions }) => {
  const p = page!;
  await p.emulateMedia({ colorScheme: "light" });
  await p.goto(server!.url + (route === "settings" ? settingsPath : `/${route}`));
  await p.locator(selector).first().waitFor();

  const read = () => p.evaluate(`(() => {
    const style = getComputedStyle(document.querySelector(${JSON.stringify(selector)}));
    return {
      color: style.color,
      background: style.backgroundColor,
      transitions: style.transitionProperty.split(",").map((name) => name.trim()),
    };
  })()`) as Promise<{ color: string; background: string; transitions: string[] }>;

  const light = await read();
  expect(light.transitions).toEqual(expect.arrayContaining(transitions));
  for (const property of ["color", "background-color", "all"]) expect(light.transitions).not.toContain(property);

  await p.emulateMedia({ colorScheme: "dark" });
  await waitForExpr(p, `matchMedia('(prefers-color-scheme: dark)').matches`);
  const dark = await read();
  expect(dark.color).not.toBe(light.color);
  expect(dark.background).not.toBe(light.background);
  expect(dark.transitions).toEqual(light.transitions);

  await p.emulateMedia({ colorScheme: "light" });
  await waitForExpr(p, `matchMedia('(prefers-color-scheme: light)').matches`);
  expect(await read()).toEqual(light);
});
