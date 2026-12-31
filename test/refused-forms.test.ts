// A form that is refused comes back as the person left it: where it was, with what was typed in it, and with the reason on
// the screen. The answer may be a new page, so the browser's own record of layout shifts never sees such a move.
import { beforeAll, describe, expect, test } from "vitest";
import type { Page } from "playwright-core";
import { api, base, mintToken, page as html, signedIn } from "./helpers";
import { AUTHOR } from "./instance";
import { newPage, sideways, still } from "./pw";

const WIDTHS = [320, 375, 1280];
let page: Page;
beforeAll(async () => {
  page = await newPage(await signedIn(AUTHOR));
});

/** The place in the page and the size of every heading, link, field and button that is shown, the reason's own link aside. */
const places = (page: Page) => page.evaluate<string[]>(`[...document.querySelectorAll("h1, h2, a, label, input, select, textarea, summary, button")].filter((el) => el.checkVisibility() && !el.closest("[role=alert]")).map((el) => {
  const { x, y, width, height } = el.getBoundingClientRect();
  return el.localName + " " + (el.id || el.textContent.trim()) + " " + [x, y + scrollY, width, height].map(Math.round);
})`);

/** Presses the button and expects the same page again, with this reason in view. */
async function refused(page: Page, button: string, why: string | RegExp, kept: Record<string, string>) {
  const before = await places(page);
  await page.getByRole("button", { name: button }).click();
  const reason = page.getByRole("alert").filter({ hasText: /./ });
  await reason.waitFor();
  await still(page);
  expect(await reason.innerText()).toMatch(why);
  expect(await page.evaluate("getComputedStyle(document.querySelector('[role=alert]:not(:empty)').nextElementSibling).visibility"), "the text whose place it takes").toBe("hidden");
  expect(await places(page)).toEqual(before);
  const { y, height } = (await reason.boundingBox())!;
  expect(y >= 0 && y + height <= page.viewportSize()!.height, `the reason is on the screen, at ${y}`).toBe(true);
  for (const [field, value] of Object.entries(kept)) expect(await page.locator(field).inputValue(), field).toBe(value);
  expect(await sideways(page)).toBeNull();
}

test.each(WIDTHS)("at %i px a refused token or erase form is where it was, with what was typed and why it was refused", async (width) => {
  await page.setViewportSize({ width, height: 640 });
  await page.goto(`${base}/tokens`);
  await page.locator("#name").fill(" ");
  await refused(page, "Create token", "Give the token a name of 1 to 64 characters, without control characters.", {});
  // The limits that were chosen are open, as they were when the button was pressed.
  await page.locator("#name").fill("one Share");
  await page.locator(".token-scope summary").click();
  await page.locator("#role").selectOption("slug_writer");
  await refused(page, "Create token", "Check the role, the Share pin (12 characters), the expiry (such as 7d) and the max Share days.", { "#name": "one Share", "#role": "slug_writer" });

  await page.goto(base);
  for (const [typed, why] of [["my report", "Paste a Share's link, or its 12-character slug."], ["AAAAAAAAAAAA", "No Share with that link or slug on this Instance."]] as const) {
    await page.locator("#erase-share").fill(typed);
    await refused(page, "Review and erase", why, { "#erase-share": typed });
  }
});

describe("the settings of a Share", () => {
  let plain: Page, call: ReturnType<typeof api>;
  beforeAll(async () => {
    plain = await newPage({ ...(await signedIn(AUTHOR)), javaScriptEnabled: false });
    call = api(await mintToken("refused-forms"));
  });

  test.each(WIDTHS)("at %i px are where they were when a save is refused or comes too late, and so is the card that erases the Share", async (width) => {
    const { slug } = (await call("POST", "/api/shares", { title: "Settings", html: html("settings") })).json as { slug: string };
    const path = `${base}/shares/${slug}/settings`;
    let edits = 0;
    const elsewhere = async () => expect((await call("PATCH", `/api/shares/${slug}/settings`, { tags: { edit: String(++edits) } })).status).toBe(200);
    const late = /^Settings changed in another tab or session\./;

    await page.setViewportSize({ width, height: 640 });
    await page.goto(path);
    await expect.poll(() => page.locator(".hg-nojs").count()).toBe(0);
    // A screen reader announces what changes in a region that it already knows: each one is there before it says anything.
    expect([await page.getByRole("alert").count(), await page.getByRole("status").count()]).toEqual([3, 1]);
    await page.getByRole("radio", { name: /^Private/ }).check();
    await elsewhere();
    const before = await places(page);
    let during: string[] = [];
    await page.route(path, async (route) => {
      if (route.request().method() === "PATCH") during = await places(page);
      await route.continue();
    });
    await refused(page, "Save settings", late, {});
    expect(during, "while the save is on its way").toEqual(before);
    await page.unroute(path);

    await plain.setViewportSize({ width, height: 640 });
    await plain.goto(path);
    await plain.getByRole("radio", { name: /^Private/ }).check();
    await elsewhere();
    await refused(plain, "Save settings", late, {});
    for (const [field, typed, why] of [["#settings-emails", "long-name.".repeat(30), /^Invalid email address: /], ["#settings-tags", `{"${"k".repeat(65)}": "v"}`, /^Invalid tag /]] as const) {
      await plain.goto(path);
      await plain.locator(field).fill(typed);
      await refused(plain, "Save settings", why, { [field]: typed });
    }
  });

  test("take along what is still in a field when Save is pressed, or bring the person back to it with the reason", async () => {
    const { slug } = (await call("POST", "/api/shares", { title: "Settings", html: html("settings") })).json as { slug: string };
    const emails = ["maria.fernanda.silva@example.com", "joao.pedro.souza@example.com"];
    const stored = async () => (await call("GET", `/api/shares/${slug}/settings`)).json.emails as string[];
    await call("PATCH", `/api/shares/${slug}/settings`, { visibility: "restricted", emails: emails.slice(0, 1) });
    // As tall as a large phone: with the list off the screen, Chrome holds still what is under it, and nothing shows.
    await page.setViewportSize({ width: 375, height: 900 });
    await page.goto(`${base}/shares/${slug}/settings`);
    await expect.poll(() => page.locator(".hg-nojs").count()).toBe(0);
    const field = page.locator("#settings-emails-input"), reason = page.locator("#settings-emails-err");
    // Held as long as a finger rests on it: a list that grows meanwhile takes the button away, and the press comes to nothing.
    const press = () => page.getByRole("button", { name: "Save settings" }).click({ delay: 80 });

    await field.fill(emails[1]!);
    await press();
    await expect.poll(() => page.getByRole("status").innerText()).toBe("Settings saved.");
    expect(await stored()).toEqual(emails);

    await page.setViewportSize({ width: 375, height: 640 });
    await field.fill("maria@empresa");
    await press();
    await expect.poll(() => reason.innerText()).toBe("Invalid email address: maria@empresa.");
    expect(await page.evaluate("document.activeElement.id")).toBe("settings-emails-input");
    const { y, height } = (await reason.boundingBox())!;
    expect(y >= 0 && y + height <= 640, `the reason is on the screen, at ${y}`).toBe(true);
    expect([await field.inputValue(), await stored()]).toEqual(["maria@empresa", emails]);
  });
});
