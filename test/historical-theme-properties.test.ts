import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, test } from "vitest";
import { AUTHOR, PAGE, startInstance, stopAccess, type Instance } from "./reviewer-beta10-harness";

const run = promisify(execFile);
const browserBin = join(process.cwd(), "node_modules/.bin/agent-browser");
const session = `htmlgate-historical-theme-${process.pid}`;
let instance: Instance | undefined;
let server: Awaited<ReturnType<Instance["listen"]>> | undefined;
let settingsPath: string;
let headers: string;

async function browser(...args: string[]): Promise<string> {
  return (await run(browserBin, ["--session", session, ...args], { timeout: 30_000 })).stdout.trim();
}

beforeAll(async () => {
  instance = await startInstance();
  const created = await instance.api("POST", "/api/shares", { html: PAGE, title: "Theme fixture" });
  expect(created.status).toBe(201);
  settingsPath = `/shares/${created.json.slug}/settings`;
  headers = JSON.stringify({ "cf-access-jwt-assertion": await instance.jwt(AUTHOR) });
  server = await instance.listen();
  await browser("open", "about:blank");
});

afterAll(async () => {
  try {
    await browser("close");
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
  await browser("set", "media", "light");
  await browser("set", "headers", headers);
  await browser("open", server!.url + (route === "settings" ? settingsPath : `/${route}`));
  await browser("wait", selector);

  const query = JSON.stringify(selector);
  const read = async () => JSON.parse(await browser("eval", `(() => {
    const style = getComputedStyle(document.querySelector(${query}));
    return {
      color: style.color, background: style.backgroundColor,
      transitions: style.transitionProperty.split(',').map((name) => name.trim())
    };
  })()`)) as { color: string; background: string; transitions: string[] };

  const light = await read();
  expect(light.transitions).toEqual(expect.arrayContaining(transitions));
  for (const property of ["color", "background-color", "all"]) expect(light.transitions).not.toContain(property);

  await browser("set", "media", "dark");
  await browser("wait", "--fn", `matchMedia('(prefers-color-scheme: dark)').matches`);
  const dark = await read();
  expect(dark.color).not.toBe(light.color);
  expect(dark.background).not.toBe(light.background);
  expect(dark.transitions).toEqual(light.transitions);

  await browser("set", "media", "light");
  await browser("wait", "--fn", `matchMedia('(prefers-color-scheme: light)').matches`);
  expect(await read()).toEqual(light);
});
