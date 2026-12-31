// A form that is refused comes back as the person left it: where it was, with what was typed in it, and with the reason on
// the screen. The answer may be a new page, so the browser's own record of layout shifts never sees such a move.
import * as fc from "fast-check";
import { beforeAll, describe, expect, test } from "vitest";
import type { Page } from "playwright-core";
import { api, base, mintToken, page as html, signedIn } from "./helpers";
import { accessJwt, AUTHOR, inProcess } from "./instance";
import { newPage, sideways, still } from "./pw";

const WIDTHS = [320, 375, 1280];
let page: Page, plain: Page, call: ReturnType<typeof api>;
beforeAll(async () => {
  page = await newPage(await signedIn(AUTHOR));
  plain = await newPage({ ...(await signedIn(AUTHOR)), javaScriptEnabled: false });
  call = api(await mintToken("refused-forms"));
});
const share = async (title = "Settings") => (await call("POST", "/api/shares", { title, html: html(title) })).json.slug as string;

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
  expect(await reason.evaluate((el) => el.ownerDocument.defaultView!.getComputedStyle(el.nextElementSibling).visibility), "the text whose place it takes").toBe("hidden");
  expect(await places(page)).toEqual(before);
  const { y, height } = (await reason.boundingBox())!;
  expect(y >= 0 && y + height <= page.viewportSize()!.height, `the reason is on the screen, at ${y}`).toBe(true);
  for (const [field, value] of Object.entries(kept)) expect(await page.locator(field).inputValue(), field).toBe(value);
  expect(await sideways(page)).toBeNull();
}

test.each(WIDTHS)("at %i px a refused token or erase form is where it was, with what was typed and why it was refused", async (width) => {
  // What was asked of the list beside the form is part of what was typed.
  await share("Budget");
  await share("Report");
  await page.setViewportSize({ width, height: 640 });
  await page.goto(`${base}/tokens?hide=status`);
  await page.locator("#name").fill(" ");
  await refused(page, "Create token", "Give the token a name of 1 to 64 characters, without control characters.", {});
  // The limits that were chosen are open, as they were when the button was pressed.
  await page.locator("#name").fill("one Share");
  await page.locator(".token-scope summary").click();
  await page.locator("#role").selectOption("slug_writer");
  await refused(page, "Create token", "Check the role, the Share pin (12 characters), the expiry (such as 7d) and the max Share days.", { "#name": "one Share", "#role": "slug_writer" });

  const search = page.getByRole("searchbox");
  await page.goto(`${base}/?q=budget&size=10`);
  for (const [typed, why] of [["my report", "Paste a Share's link, or its 12-character slug."], ["AAAAAAAAAAAA", "No Share with that link or slug on this Instance."]] as const) {
    await page.locator("#erase-share").fill(typed);
    await refused(page, "Review and erase", why, { "#erase-share": typed });
    expect(await search.inputValue()).toBe("budget");
  }
  // The list goes on working on a page that refused a form, whose own address is another. As the script leaves it, it comes back.
  await search.fill("report");
  await expect.poll(() => page.url()).toBe(`${base}/?q=report&size=10`);
  await page.locator("#erase-share").fill("my report");
  await page.getByRole("button", { name: "Review and erase" }).click();
  await page.getByRole("alert").filter({ hasText: "Paste a Share's link" }).waitFor();
  expect([await search.inputValue(), await page.locator("#rows").innerText()]).toEqual(["report", expect.stringContaining("Report")]);

  await plain.setViewportSize({ width, height: 640 });
  await plain.goto(`${base}/?q=budget`);
  await plain.locator("#erase-share").fill("my report");
  await refused(plain, "Review and erase", "Paste a Share's link", { "#erase-share": "my report", "input[type=search]": "budget" });
});

test("the answer to a form shows the list that stood beside the form, whatever was done before", async () => {
  const i = await inProcess();
  const slug = (await i.api("POST", "/api/shares", { title: "Report", html: html("a list") })).json.slug as string;
  // Who signed in before the last revoke-all is refused by every form.
  const now = Math.floor(Date.now() / 1000), old = await accessJwt(AUTHOR, { iat: now - 120 });
  i.fake.sqlite.prepare("INSERT INTO revocations (id, at) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET at = excluded.at").run((now - 60) * 1000);
  const lists = { "/": ["", "q=report", "q=%22%3E%26x", "size=10"], "/tokens": ["", "q=test", "q=%22%3E%26x", "status=active&size=25"] };
  const actions = (page: string) => [...page.matchAll(/<form method="post" action="([^"#]*)/g)].map(([, action]) => action!.replaceAll("&amp;", "&"));
  const isRevoke = (action: string) => action.includes("/revoke");

  const step = fc.record({ script: fc.boolean(), one: fc.nat(3), form: fc.nat(9), stale: fc.boolean() });
  await fc.assert(fc.asyncProperty(fc.constantFrom("/" as const, "/tokens" as const), fc.nat(3), fc.array(step, { minLength: 1, maxLength: 6 }), async (path, first, steps) => {
    const at = (list: string) => path + (list && `?${list}`);
    const get = async (list: string, headers = {}) => (await i.call(at(list), { as: AUTHOR, headers })).text();
    let asked = lists[path][first]!, address = at(asked), page = await get(asked), rows = page;
    for (const { script, one, form, stale } of steps) {
      if (script) {
        // What src/ui/board.ts does where it runs: other rows, and their address.
        if (!page.includes("<script")) continue;
        asked = lists[path][one]!;
        address = at(asked);
        rows = await get(asked, { "sec-fetch-dest": "empty" });
      } else {
        const all = [...actions(page).filter((action) => !isRevoke(action)), ...actions(rows).filter(isRevoke)];
        const action = all[form % all.length]!;
        const body = path === "/tokens" ? `name=${one % 2 ? "" : "another"}` : page.includes('name="confirm"') ? "share=AAAAAAAAAAAA&confirm=1" : `share=${one % 2 ? "a typo" : slug}`;
        const headers = { origin: i.HOST, referer: i.HOST + address, "content-type": "application/x-www-form-urlencoded", "cf-access-jwt-assertion": stale || isRevoke(action) ? old : await accessJwt(AUTHOR) };
        const res = await i.call(action, { method: "POST", headers, body });
        expect([200, 400, 403, 404]).toContain(res.status);
        page = rows = await res.text();
        address = action;
        if (page.includes('name="confirm"')) expect(page).toContain('href="' + at(asked) + '">Keep it</a>');
      }
      expect(/ data-q="([^"]*)"/.exec(rows)?.[1]!.replaceAll("&amp;", "&"), address).toBe(asked);
    }
  }), { seed: 1, numRuns: 80 });
});

describe("the settings of a Share", () => {
  test.each(WIDTHS)("at %i px are where they were when a save is refused or comes too late, and so is the card that erases the Share", async (width) => {
    const slug = await share(), path = `${base}/shares/${slug}/settings`;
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
    const slug = await share();
    const listed = "maria.fernanda.silva@example.com", other = "joao.pedro.souza@example.com";
    const stored = async () => (await call("GET", `/api/shares/${slug}/settings`)).json.emails as string[];
    // As tall as a large phone: with the list off the screen, Chrome holds still what is under it, and nothing shows.
    await page.setViewportSize({ width: 375, height: 900 });
    const field = page.locator("#settings-emails-input"), reason = page.locator("#settings-emails-err");
    // Held as long as a finger rests on it: a list that grows meanwhile takes the button away, and the press comes to nothing.
    const save = page.getByRole("button", { name: "Save settings" });
    const press = () => save.click({ delay: 80 });
    const onScreen = async () => (await save.boundingBox())!.y;
    const tag = page.locator("#settings-tags-input"), saved = page.getByRole("status"), wrongTag = page.locator("#settings-tags-err");
    const again = "maria.fernanda.… is already in the list.";

    // An address that is in the list already is no reason to stop. A wrong tag is one, after the address beside it was taken along.
    for (const [typed, label, answer, said, about, kept] of [
      [other, "", saved, "Settings saved.", "", [listed, other]],
      [listed.toUpperCase(), "", saved, "Settings saved.", again, [listed]],
      [listed, "a b:c", wrongTag, /^Invalid tag "a b"\./, again, [listed]],
      [other, "a b:c", wrongTag, /^Invalid tag "a b"\./, "", [listed]],
    ] as const) for (const block of ["end", "center"] as const) {
      await call("PATCH", `/api/shares/${slug}/settings`, { visibility: "restricted", emails: [listed] });
      await page.goto(`${base}/shares/${slug}/settings`);
      await expect.poll(() => page.locator(".hg-nojs").count()).toBe(0);
      await field.fill(typed);
      await tag.fill(label);
      // At the foot of the screen, where a person who scrolls down to it meets it, or in the middle.
      await save.evaluate((el, block) => el.scrollIntoView({ block }), block);
      const pressedAt = await onScreen();
      await press();
      await expect.poll(() => answer.innerText()).toMatch(said);
      expect([await reason.innerText(), await stored()]).toEqual([about, kept]);
      // A page scrolls by whole pixels, and a row need not be as many high.
      expect(Math.abs(await onScreen() - pressedAt), `"${typed}" and "${label}", the button at the ${block}: it stays under the finger, whatever was taken along or refused`).toBeLessThan(1);
    }

    // Its field can be anywhere: off the screen, or at the very top of it, where the reason that stands above it is not in view.
    await page.setViewportSize({ width: 375, height: 640 });
    for (const [input, typed, why] of [[field, "maria@empresa", "Invalid email address: maria@empresa."], [tag, "a b:c", /^Invalid tag "a b"\./]] as const) {
      const said = page.locator(`#${(await input.getAttribute("id"))!.replace("input", "err")}`);
      // A mouse takes the focus to the button. A finger on an iPhone leaves it in the field.
      for (const [top, how] of [[-200, "mouse"], [2, "mouse"], [-200, "finger"], [2, "Enter"]] as const) {
        await input.fill("");
        await input.fill(typed);
        await input.evaluate((el, top) => el.ownerDocument.defaultView!.scrollBy(0, el.getBoundingClientRect().top - top), top);
        await (how === "Enter" ? page.keyboard.press("Enter") : how === "mouse" ? press() : save.dispatchEvent("click"));
        await expect.poll(() => said.innerText()).toMatch(why);
        expect(await page.evaluate("document.activeElement.id")).toBe(await input.getAttribute("id"));
        for (const [name, part] of [["the reason", said], ["its field", input]] as const) {
          const { y, height } = (await part.boundingBox())!;
          expect(y >= 0 && y + height <= 640, `${how}, the field at ${top}: ${name} is on the screen, at ${y}`).toBe(true);
        }
        expect([await input.inputValue(), await stored()]).toEqual([typed, [listed]]);
      }
      await input.fill("");
    }
  });

  test.each(WIDTHS)("at %i px stay where they are when saving as Public clears the recipients, with the answer on the screen and the focus where it was", async (width) => {
    const slug = await share(), save = page.getByRole("button", { name: "Save settings" });
    await call("PATCH", `/api/shares/${slug}/settings`, { visibility: "restricted", emails: ["ana@example.com", "maria.fernanda.silva@example.com", "joao.pedro.souza@example.com"] });
    await page.setViewportSize({ width, height: 640 });
    await page.goto(`${base}/shares/${slug}/settings`);
    await expect.poll(() => page.locator(".hg-nojs").count()).toBe(0);
    await page.getByRole("radio", { name: /^Public/ }).check();
    // The button is at the foot of the screen: were the answer under it on a narrow one, showing it would move the button.
    await save.evaluate((el) => el.scrollIntoView({ block: "end" }));
    const before = (await places(page)).filter((place) => !place.startsWith("button  ")), { y: pressedAt } = (await save.boundingBox())!;
    await save.press("Enter");
    const said = page.getByRole("status");
    const seen = async (screen: number) => {
      const { y, height } = (await said.boundingBox())!;
      expect(y >= 0 && Math.floor(y + height) <= screen, `the answer is on the screen, at ${y}`).toBe(true);
    };
    await expect.poll(() => said.innerText()).toBe("Settings saved.");
    expect(await page.locator("#settings-emails-list").innerText()).toBe("No recipient emails added yet.");
    expect(await places(page)).toEqual(before);
    expect((await save.boundingBox())!.y, "the button is where it was on the screen").toBeCloseTo(pressedAt, 0);
    await seen(640);
    expect(await page.evaluate("document.activeElement.textContent"), "the button still has the focus").toBe("Save settings");
    // On a screen so low that the button can be at the top of it, the answer above it comes into view.
    await page.setViewportSize({ width, height: 300 });
    await save.evaluate((el) => el.ownerDocument.defaultView!.scrollBy(0, el.getBoundingClientRect().top));
    await save.press("Enter");
    await seen(300);
  });
});
