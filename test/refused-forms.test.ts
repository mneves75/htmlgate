// A form that is refused comes back as the person left it: where it was, with what was typed in it, and with the reason on
// the screen. The answer is a new page, so the browser's own record of layout shifts never sees such a move. The settings
// form's answers are in test/settings-page.test.ts.
import { beforeAll, expect, test } from "vitest";
import type { Page } from "playwright-core";
import { base, signedIn } from "./helpers";
import { AUTHOR } from "./instance";
import { newPage, sideways, still } from "./pw";

let page: Page;
beforeAll(async () => {
  page = await newPage(await signedIn(AUTHOR));
});

/** The place in the page and the size of every heading, link, field and button that is shown. */
const places = () => page.evaluate<string[]>(`[...document.querySelectorAll("h1, h2, a, label, input, select, summary, button")].filter((el) => el.checkVisibility()).map((el) => {
  const { x, y, width, height } = el.getBoundingClientRect();
  return el.localName + " " + (el.id || el.textContent.trim()) + " " + [x, y + scrollY, width, height].map(Math.round);
})`);

/** Presses the button and expects the same page again, with this reason in view. */
async function refused(button: string, why: string, kept: Record<string, string>) {
  const before = await places();
  await page.getByRole("button", { name: button }).click();
  const reason = page.getByRole("alert");
  await reason.waitFor();
  await still(page);
  expect(await reason.innerText()).toBe(why);
  expect(await places()).toEqual(before);
  const { y, height } = (await reason.boundingBox())!;
  expect(y >= 0 && y + height <= page.viewportSize()!.height, `the reason is on the screen, at ${y}`).toBe(true);
  for (const [field, value] of Object.entries(kept)) expect(await page.locator(field).inputValue(), field).toBe(value);
  expect(await sideways(page)).toBeNull();
}

test.each([320, 375, 1280])("at %i px a refused token or erase form is where it was, with what was typed and why it was refused", async (width) => {
  await page.setViewportSize({ width, height: 640 });
  await page.goto(`${base}/tokens`);
  await page.locator("#name").fill(" ");
  await refused("Create token", "Give the token a name of 1 to 64 characters, without control characters.", {});
  // The limits that were chosen are open, as they were when the button was pressed.
  await page.locator("#name").fill("one Share");
  await page.locator(".token-scope summary").click();
  await page.locator("#role").selectOption("slug_writer");
  await refused("Create token", "Invalid token scope or expiry: choose a valid role, 12-character Share slug when pinned, expiry duration, or max Share days.", { "#name": "one Share", "#role": "slug_writer" });

  await page.goto(base);
  for (const [typed, why] of [["my report", "Paste a Share's link, or its 12-character slug."], ["AAAAAAAAAAAA", "No Share with that link or slug on this Instance."]] as const) {
    await page.locator("#erase-share").fill(typed);
    await refused("Review and erase", why, { "#erase-share": typed });
  }
});
