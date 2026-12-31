// The settings page of one Share: the form that works by itself, the same change sent as JSON by the page's script, and the
// script in a browser. test/share-settings.test.ts has the same settings over the Publisher API.
import * as fc from "fast-check";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import type { Page } from "playwright-core";
import { MAX_RECIPIENTS } from "../src/email";
import { readShareSettingsForm } from "../src/share-settings";
import { MAX_TAG_VALUE, MAX_TAGS, TAG_KEY } from "../src/tags";
import { parseTagInputDraft, tagInputDraft } from "../src/ui/email-tag";
import { SETTINGS_EN } from "../src/ui/settings-i18n";
import { api, asPerson, base, localSql, mintToken, page as html, signedIn } from "./helpers";
import { AUTHOR } from "./instance";
import { axe, newPage, sideways, still } from "./pw";

interface Now { visibility: string; emails: string[]; tags: Record<string, string>; revision: string; error?: { code: string } }

let call: ReturnType<typeof api>;
beforeAll(async () => {
  call = api(await mintToken("settings-page"));
});
const share = async (settings: Record<string, unknown>) => {
  const slug = (await call("POST", "/api/shares", { title: "Settings", html: html("settings") })).json.slug as string;
  expect((await call("PATCH", `/api/shares/${slug}/settings`, settings)).status).toBe(200);
  return { slug, path: `/shares/${slug}/settings` };
};
const settings = async (slug: string) => (await call("GET", `/api/shares/${slug}/settings`)).json as Now;
/** The settings page's own request, answered with its status and what it says. */
async function patch(path: string, body: unknown, site = "same-origin") {
  const headers = { "content-type": "application/json", "sec-fetch-site": site };
  const res = await fetch(base + path, await asPerson(AUTHOR, { method: "PATCH", headers, body: JSON.stringify(body) }));
  return { status: res.status, now: await res.json<Now>() };
}
const post = async (path: string, fields: Record<string, string>, site = "same-origin") =>
  fetch(base + path, await asPerson(AUTHOR, { method: "POST", redirect: "manual", headers: { "sec-fetch-site": site }, body: new URLSearchParams(fields) }));
async function revisionOf(path: string) {
  const res = await fetch(base + path, await asPerson(AUTHOR));
  expect(res.status).toBe(200);
  return /name="revision" value="([^"]*)"/.exec(await res.text())![1]!.replaceAll("&quot;", '"').replaceAll("&amp;", "&");
}

describe("the form", () => {
  const read = async (fields: Record<string, string> | string, type = "application/x-www-form-urlencoded") => {
    const { wants } = await readShareSettingsForm(new Request("https://a.example", { method: "POST", headers: { "content-type": type }, body: typeof fields === "string" ? fields : new URLSearchParams(fields) }));
    return typeof wants === "function" ? wants(SETTINGS_EN) : wants;
  };
  const form = { visibility: "private", emails: "", tags: "", revision: "1" };

  test("keeps a tag's value as it is, drops empty lines and clears what is blank", async () => {
    expect(await read({ visibility: "restricted", emails: "one@example.test\r\n\r\ntwo@example.test", tags: '{"status":"a=b\\nline"}', revision: "0[]{}" }))
      .toEqual({ visibility: "restricted", emails: ["one@example.test", "two@example.test"], tags: { status: "a=b\nline" }, revision: "0[]{}" });
    expect(await read(form)).toEqual({ visibility: "private", emails: [], tags: {}, revision: "1" });
  });

  test("adds what is typed in the two fields and not yet in their lists", async () => {
    expect(await read({ ...form, emails: "one@example.test", tags: '{"team":"design"}', email: "two@example.test; Three@Example.Test", tag: "urgent, team:finance" }))
      .toEqual({ visibility: "private", emails: ["one@example.test", "two@example.test", "three@example.test"], tags: { team: "finance", urgent: "" }, revision: "1" });
  });

  // What the reader can mend is said in words, the rest is a status.
  test.each<[string, Record<string, string> | string, number | string]>([
    ["fields are missing", { visibility: "private" }, 400],
    ["there is no revision", { visibility: "private", emails: "", tags: "{}" }, 400],
    ["an address on a line is none", { ...form, emails: "one@example.test\nno address" }, "Invalid email address: no address."],
    ["an address typed beside the list is none", { ...form, email: "one@example.test two@" }, "Invalid email address: two@."],
    ["there are more addresses than a Share takes", { ...form, emails: "a@example.test\n".repeat(101) }, "At most 100 recipient"],
    ["the tags are a list", { ...form, tags: "[]" }, 'Invalid tag "[]".'],
    ["the tags are not JSON", { ...form, tags: '{"team"}' }, 'Invalid tag "{"team"}".'],
    ["a tag's value is no text", { ...form, tags: '{"team":42}' }, "A tag's value is text of at most 256 characters."],
    ["a byte in it is not UTF-8", "visibility=private&emails=&tags=%7B%22status%22%3A%22%FF%22%7D&revision=1", 400],
    ["it is too large", { ...form, tags: "x".repeat(102_400) }, 413],
    ["a field comes twice", "visibility=private&visibility=public&emails=&tags=&revision=1", 400],
    ["a field is unknown", { ...form, other: "1" }, 400],
    ["what is typed is no tag", { ...form, tag: "not a key" }, 'Invalid tag "not a key".'],
    ["a tag is nested as deep as there is room for", "visibility=private&emails=&revision=1&tags=%7B%22a%22:" + "[".repeat(51_000) + "]".repeat(51_000) + "%7D", "A tag's value is text of at most 256 characters."],
  ])("is refused when %s", async (_, fields, answer) => {
    expect(await read(fields)).toEqual(typeof answer === "string" ? expect.stringContaining(answer) : answer);
  });

  test("a tag on offer is read back as that tag, whatever its value holds", async () => {
    const key = fc.oneof(fc.stringMatching(TAG_KEY), fc.constantFrom("__proto__", "constructor"));
    const value = fc.array(fc.constantFrom("a", " ", ",", ";", ":", "=", "{", "}", '"', "\\", "\n", "\r", "\t", "ç"), { maxLength: 6 }).map((all) => all.join(""));
    await fc.assert(fc.property(key, value, (k, v) => {
      const draft = tagInputDraft(k, v), read = parseTagInputDraft(draft, {});
      expect(read.ok && Object.entries(read.next)).toEqual([[k, v]]);
      // A field of one line keeps no line break.
      expect(draft).not.toMatch(/[\r\n]/);
    }), { numRuns: 1000 });
    expect([tagInputDraft("team", "design"), tagInputDraft("urgent", "")]).toEqual(["team:design", "urgent"]);
  });

  test("is refused when it is sent as anything but a form", async () => {
    const sent = new URLSearchParams(form).toString();
    expect(await read(sent)).toMatchObject({ visibility: "private" });
    expect(await read(sent, "text/plain")).toBe(400);
  });
});

describe("a change made on the page", () => {
  test("comes from the page itself, names the settings it was made to, and answers with what they are now", async () => {
    const { slug, path } = await share({ visibility: "gated" });
    const access = { visibility: "restricted", emails: ["alice@example.test"], tags: { team: "finance", status: "ok" } };
    const expectedRevision = await revisionOf(path);
    expect(await patch(path, { ...access, expectedRevision }, "cross-site")).toMatchObject({ status: 403, now: { error: { code: "refused" } } });
    const form = { visibility: "public", emails: "", tags: "{}", revision: expectedRevision };
    expect((await post(path, form, "cross-site")).status).toBe(404);
    expect((await post(path, { ...form, tags: '{"status":42}' })).status).toBe(400);
    expect((await post(path, { ...form, tags: "x".repeat(103_000) })).status).toBe(413);
    for (const bad of [access, { visibility: "private" }, { emails: [] }, { tags: {} }, { ...access, expectedRevision: 1 }, { ...access, expectedRevision, other: 1 }]) {
      expect((await patch(path, bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await patch("/shares/AAAAAAAAAAAA/settings", { tags: {}, expectedRevision })).status).toBe(404);
    expect(await settings(slug)).toMatchObject({ visibility: "gated", emails: [], tags: {} });
    expect(await patch(path, { ...access, expectedRevision })).toEqual({ status: 200, now: { ...access, revision: await revisionOf(path) } });
    expect(await settings(slug)).toMatchObject(access);
    expect((await call("GET", `/api/shares/${slug}`)).json.changed_by).toEqual({ id: "author", name: null });
  });

  test("never undoes what another session did", async () => {
    const { slug, path } = await share({ visibility: "public" });
    const old = await revisionOf(path);
    const closed = await patch(path, { visibility: "private", emails: [], expectedRevision: old });
    expect(closed.status).toBe(200);
    // The first session still holds the Public state: it is told what holds now, by the script's request and by the form.
    expect(await patch(path, { visibility: "public", emails: ["alice@example.test"], expectedRevision: old })).toEqual({ status: 409, now: closed.now });
    const form = await post(path, { visibility: "public", emails: "alice@example.test", tags: "{}", revision: old });
    expect(form.status).toBe(409);
    expect(await form.text()).toContain("Settings changed in another tab or session");
    const tagged = await patch(path, { tags: { reviewed: "yes" }, expectedRevision: closed.now.revision });
    expect(tagged).toMatchObject({ status: 200, now: { visibility: "private", emails: [], tags: { reviewed: "yes" } } });
    // The tags are written whole, so a late change of them alone would take away what the other session put there.
    expect(await patch(path, { tags: { late: "" }, expectedRevision: closed.now.revision })).toEqual({ status: 409, now: tagged.now });
    expect((await fetch(`${base}/p/${slug}`)).status).toBe(404);
  });

  test("is not held up by a new Version, a title or an end, which change no setting", async () => {
    const { slug, path } = await share({ visibility: "restricted", emails: ["alice@example.test"], tags: { team: "design" } });
    const publish = async () => {
      expect((await call("PUT", `/api/shares/${slug}`, { html: html("again"), title: "Again" })).status).toBe(200);
      expect((await call("PATCH", `/api/shares/${slug}`, { title: "Again and again", expires_at: Date.now() + 3_600_000 })).status).toBe(200);
    };
    const byScript = await revisionOf(path);
    await publish();
    expect(await patch(path, { tags: { team: "design", reviewed: "yes" }, expectedRevision: byScript })).toMatchObject({ status: 200, now: { tags: { reviewed: "yes" } } });
    const byForm = await revisionOf(path);
    await publish();
    expect((await post(path, { visibility: "gated", emails: "", tags: "{}", revision: byForm })).status).toBe(303);
    expect(await settings(slug)).toMatchObject({ visibility: "gated", emails: [], tags: {} });
  });

  test("that is sent twice, by a double click or after its answer was lost, is saved and no conflict, unless another came between", async () => {
    const { slug, path } = await share({ visibility: "restricted", emails: ["alice@example.test"], tags: { team: "design" } });
    const expectedRevision = await revisionOf(path);
    // A Public Share keeps no recipients, though the form that made it one still names them.
    const all = { visibility: "public", emails: ["alice@example.test"], tags: { team: "ops", urgent: "" } };
    const byForm = async () => (await post(path, { ...all, emails: all.emails.join("\r\n"), tags: JSON.stringify(all.tags), revision: expectedRevision })).status;
    const byScript = async (body: Record<string, unknown> = all) => (await patch(path, { ...body, expectedRevision })).status;
    expect([await byForm(), await byForm(), await byScript()]).toEqual([303, 303, 200]);
    expect(await settings(slug)).toMatchObject({ ...all, emails: [] });
    // One that names some of the settings does not say what its page shows of the others.
    expect([await byScript({ visibility: "public" }), await byScript({ tags: all.tags })]).toEqual([409, 409]);
    await call("PATCH", `/api/shares/${slug}/settings`, { tags: { team: "ops" } });
    expect([await byForm(), await byScript()]).toEqual([409, 409]);
    expect((await settings(slug)).tags).toEqual({ team: "ops" });
  });

  test("can take the largest settings there are to the largest there are, by the script and by the form", async () => {
    const most = (letter: string) => ({
      emails: Array.from({ length: MAX_RECIPIENTS }, (_, i) => `${letter}${String(i).padStart(3, "0")}${"x".repeat(60)}@${`${"y".repeat(60)}.`.repeat(3)}zz.com`),
      tags: Object.fromEntries(Array.from({ length: MAX_TAGS }, (_, i) => [`${letter}${i}`.padEnd(64, "k"), (letter === "b" ? "\u0001" : "中").repeat(MAX_TAG_VALUE)])),
    });
    const { slug, path } = await share({ visibility: "restricted", ...most("a") });
    const other = await patch(path, { ...most("b"), expectedRevision: await revisionOf(path) });
    expect([other.status, other.now.emails, other.now.tags]).toEqual([200, most("b").emails, most("b").tags]);
    const { emails, tags } = most("c");
    expect((await post(path, { visibility: "restricted", emails: emails.join("\r\n"), tags: JSON.stringify(tags, null, 2), revision: other.now.revision })).status).toBe(303);
    expect(await settings(slug)).toEqual({ visibility: "restricted", emails, tags });
  });

  test("is refused from a sign-in older than the last revocation of every token", async () => {
    const { slug, path } = await share({ visibility: "private" });
    const revision = await revisionOf(path);
    await localSql(`INSERT INTO revocations (id, at) VALUES (1, ${Date.now() + 60_000}) ON CONFLICT(id) DO UPDATE SET at = excluded.at`);
    try {
      expect(await patch(path, { visibility: "public", expectedRevision: revision })).toMatchObject({ status: 403, now: { error: { code: "stale_sign_in" } } });
      const form = await post(path, { visibility: "public", emails: "", tags: "{}", revision, tag: "typed:before" });
      expect([form.status, await form.text()]).toEqual([403, expect.stringContaining('value="typed:before"')]);
    } finally {
      await localSql("DELETE FROM revocations WHERE id = 1");
    }
    expect((await settings(slug)).visibility).toBe("private");
  });
});

describe("the page in a browser", () => {
  let page: Page;
  beforeAll(async () => {
    page = await newPage({ ...(await signedIn(AUTHOR)), viewport: { width: 1280, height: 900 } });
  });
  afterEach(() => page.unrouteAll());
  const emails = () => page.locator("#settings-emails-input");
  const tags = () => page.locator("#settings-tags-input");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  /** What choosing a suggestion puts in the field. */
  const offered = async (name: string) => (await page.locator("#settings-offer option", { hasText: name }).getAttribute("value"))!;
  const says = (text: string) => expect.poll(() => page.locator("#settings").innerText(), { timeout: 10_000 }).toContain(text);

  test("recipients and tags are typed, checked, taken out and saved, and the page passes axe", async () => {
    await share({ tags: { region: "east,west" } });
    const { slug, path } = await share({ visibility: "gated" });
    await page.goto(base + path);
    await page.getByRole("radio", { name: /^Restricted/ }).check();
    await emails().fill("not-an-email");
    await button("Add").click();
    await says("Invalid email address: not-an-email.");
    await emails().fill("Alice@Example.Test, bob@example.test");
    await button("Add").click();
    await button("Remove bob@example.test").click();
    await tags().fill("urgent, owner:marcus");
    await button("Add tag").click();
    await tags().fill(await offered("region: east,west"));
    await button("Add tag").click();
    await says("Unsaved changes");
    await button("Save settings").click();
    await says("Settings saved.");
    expect(await settings(slug)).toMatchObject({ visibility: "restricted", emails: ["alice@example.test"], tags: { urgent: "", owner: "marcus", region: "east,west" } });
    await tags().fill("later");
    expect(await page.locator("#settings-status").textContent()).toBe("Unsaved changes");
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.goto(base + path);
      await still(page);
      expect(await axe(page), colorScheme).toEqual([]);
    }
    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize({ width: 320, height: 640 });
    expect(await axe(page), "320 px").toEqual([]);
    expect(await sideways(page)).toBeNull();
    await page.setViewportSize({ width: 1280, height: 900 });
  });

  test("Save with nothing changed says that what the page shows is stored only when it is, and notes no change", async () => {
    const { slug, path } = await share({ visibility: "private" });
    const stored = async () => (await call("GET", `/api/shares/${slug}`)).json;
    await page.goto(base + path);
    const before = await stored();
    await button("Save settings").click();
    await says("Settings saved.");
    expect(await stored()).toEqual(before);
    // The page still shows Private: a person who presses Save to be sure must not hear that it is.
    expect((await call("PATCH", `/api/shares/${slug}/settings`, { visibility: "public" })).status).toBe(200);
    await button("Save settings").click();
    await says("Settings changed in another tab or session.");
    expect(await page.locator("#settings-status").textContent()).not.toBe("Settings saved.");
    expect((await settings(slug)).visibility).toBe("public");
    expect((await call("DELETE", `/api/shares/${slug}`)).status).toBe(204);
    await button("Save settings").click();
    await expect.poll(() => page.locator("body").innerText(), { timeout: 10_000 }).toContain("This Share does not exist, or you cannot open it.");
  });

  test("a change made elsewhere is shown, not written over", async () => {
    const { slug, path } = await share({ visibility: "restricted", emails: ["alice@example.test"] });
    await page.goto(base + path);
    await emails().fill("carol@example.test");
    await button("Add").click();
    expect((await patch(path, { visibility: "private", emails: [], expectedRevision: await revisionOf(path) })).status).toBe(200);
    await button("Save settings").click();
    await says("Settings changed in another tab or session.");
    expect(await settings(slug)).toMatchObject({ visibility: "private", emails: [] });
    // What the page once had is no longer what is stored: going back to it is a change, and refused like one.
    await button("Remove carol@example.test").click();
    await says("Unsaved changes");
    await button("Save settings").click();
    await says("Settings changed in another tab or session.");
    // The other session is not done: what loads is what holds when it is asked for.
    expect((await patch(path, { visibility: "gated", expectedRevision: await revisionOf(path) })).status).toBe(200);
    const latest = page.getByRole("link", { name: "Load latest" });
    expect(await latest.count()).toBe(1);
    await latest.click();
    await says("No recipient emails added yet.");
    expect(await page.getByRole("radio", { name: /^Gated/ }).isChecked()).toBe(true);
    expect(await page.locator("#settings").innerText()).not.toMatch(/another tab|carol@/);
    // A tag alone is no different.
    expect((await patch(path, { tags: { team: "design" }, expectedRevision: await revisionOf(path) })).status).toBe(200);
    await tags().fill("late");
    await button("Save settings").click();
    await says("Settings changed in another tab or session.");
    expect((await settings(slug)).tags).toEqual({ team: "design" });
  });

  test("a choice made before the script has run is a change like any other", async () => {
    const { slug, path } = await share({ visibility: "public" });
    let start = () => {};
    const held = new Promise<void>((done) => { start = done; });
    await page.route(/\.js$/, async (route) => { await held; await route.continue(); });
    await page.goto(base + path, { waitUntil: "commit" });
    await page.getByRole("radio", { name: /^Private/ }).check();
    start();
    await says("Unsaved changes");
    await button("Save settings").click();
    await says("Settings saved.");
    expect((await settings(slug)).visibility).toBe("private");
  });

  test("where the script never came, the same fields are sent by the form, and a refusal gives back what was in them", async () => {
    const { slug, path } = await share({ visibility: "restricted", emails: ["alice@example.test"], tags: { team: "design" } });
    let missing = 1;
    await page.route(/\.js$/, (route) => (missing-- > 0 ? route.abort() : route.continue()));
    await page.goto(base + path);
    await page.getByRole("radio", { name: /^Gated/ }).check();
    await emails().fill("bob@example.test");
    await tags().fill("not a key");
    await button("Save settings").click();
    await says('Invalid tag "not a key".');
    expect([await emails().inputValue(), await tags().inputValue(), await page.getByRole("radio", { name: /^Gated/ }).isChecked()]).toEqual(["bob@example.test", "not a key", true]);
    expect(await settings(slug)).toMatchObject({ visibility: "restricted", emails: ["alice@example.test"], tags: { team: "design" } });
    // The script came with this page, and knows that none of it is saved.
    await tags().fill("owner:marcus");
    await button("Save settings").click();
    await says("Settings saved.");
    expect(await settings(slug)).toMatchObject({ visibility: "gated", emails: ["alice@example.test", "bob@example.test"], tags: { team: "design", owner: "marcus" } });
    await share({ tags: { region: "north,south" } });
    missing = 1;
    await page.goto(base + path);
    await tags().fill(await offered("region: north,south"));
    await button("Save settings").click();
    await says("Settings saved.");
    // The script that comes with this answer takes the fields without it away as it starts, and leaves what the page says.
    await expect.poll(() => page.locator(".hg-nojs").count(), { timeout: 10_000 }).toBe(0);
    expect(await page.locator("#settings-status").textContent()).toBe("Settings saved.");
    expect((await settings(slug)).tags).toEqual({ team: "design", owner: "marcus", region: "north,south" });
    // Another session took a recipient out meanwhile. The page that says so shows the change it did not save, not a mix.
    missing = 1;
    await page.goto(base + path);
    await tags().fill("late");
    expect((await call("PATCH", `/api/shares/${slug}/settings`, { emails: ["alice@example.test"] })).status).toBe(200);
    await button("Save settings").click();
    await says("Settings changed in another tab or session.");
    await expect.poll(() => page.locator("#settings-emails-list").innerText(), { timeout: 10_000 }).toContain("bob@example.test");
    expect(await tags().inputValue()).toBe("late");
  });

  test("with no script, a refused form stays the change it was: another session's is neither written over nor hidden by it", async () => {
    const { slug, path } = await share({ visibility: "restricted" });
    const plain = await newPage({ ...(await signedIn(AUTHOR)), javaScriptEnabled: false, viewport: { width: 375, height: 812 } });
    const recipients = plain.locator("#settings-emails"), top = async (part: string) => (await plain.locator(part).boundingBox())?.y ?? -1;
    const save = () => plain.getByRole("button", { name: "Save settings" }).click();
    /** What the page answers to a save, which has to be on the screen of who pressed the button. */
    const said = async (where = "#settings-banner") => {
      const y = await top(where);
      expect(y > 0 && y < 700, `the answer is at ${y}`).toBe(true);
      return plain.locator(where).innerText();
    };
    await plain.goto(base + path);
    expect((await patch(path, { tags: { team: "design" }, expectedRevision: await revisionOf(path) })).status).toBe(200);
    await recipients.fill("no address");
    await save();
    expect(await said()).toBe("Invalid email address: no address.");
    // The form was filled before the tag was there, so what it says of the tags is old, however often it is sent.
    await recipients.fill("bob@example.test");
    for (const _ of [1, 2]) {
      await save();
      expect(await said()).toMatch(/^Settings changed in another tab or session\..*\s+Load latest$/);
      expect(await recipients.inputValue()).toBe("bob@example.test");
    }
    expect(await settings(slug)).toMatchObject({ emails: [], tags: { team: "design" } });
    await plain.getByRole("link", { name: "Load latest" }).click();
    expect(await recipients.inputValue()).toBe("");
    const length = async () => await top("#erase-settings") - await top("#settings"), before = await length();
    await recipients.fill("bob@example.test");
    await save();
    expect(await said("#settings-status")).toBe("Settings saved.");
    expect(await length(), "a saved form is as long as it was").toBe(before);
    expect(await settings(slug)).toMatchObject({ emails: ["bob@example.test"], tags: { team: "design" } });
  });

  test("a list longer than there is room for leaves the rest in its field", async () => {
    const { path } = await share({ visibility: "restricted" });
    await page.goto(base + path);
    await emails().fill(Array.from({ length: 102 }, (_, i) => `p${i}@example.test`).join(" "));
    await button("Add").click();
    await says("At most 100 recipient email addresses per link.");
    expect(await emails().inputValue()).toBe("p100@example.test, p101@example.test");
  });

  test("a save whose answer was lost is confirmed by the next press, and the focus stays where the person has gone meanwhile", async () => {
    const { slug, path } = await share({ visibility: "private" });
    await page.goto(base + path);
    await page.route(`**${path}`, async (route) => {
      await route.fetch();
      await route.abort();
    }, { times: 1 });
    await tags().fill("team:design");
    await button("Save settings").click();
    await says("Could not confirm the save. Try again.");
    expect((await settings(slug)).tags).toEqual({ team: "design" });
    await button("Save settings").click();
    await says("Settings saved.");

    const focused = () => page.evaluate<string>("document.activeElement.textContent.trim()");
    await page.route(`**${path}`, async (route) => {
      await page.keyboard.press("Tab");
      await route.continue();
    }, { times: 1 });
    await button("Save settings").press("Enter");
    await says("Settings saved.");
    expect(await focused()).toBe("Review and erase");
  });

  test("a refused save keeps what was typed, and a signed-out one leaves the page with everything on it", async () => {
    const { path } = await share({ visibility: "restricted", emails: ["secret-recipient@example.test"] });
    await page.goto(base + path);
    let answer: Record<string, unknown> | null = { status: 403, json: { error: { code: "stale_sign_in", message: "" } } };
    await page.route(`**${path}`, (route) => (answer ? route.fulfill(route.request().isNavigationRequest() ? { contentType: "text/html", body: "<h1>Sign in</h1>" } : answer) : route.abort()));
    await tags().fill("edited");
    await button("Save settings").click();
    await says("Every token was revoked. Sign in again to save.");
    // Nothing is wrong with the values when there is no network, or when the Worker fails.
    for (answer of [null, { status: 500, body: "" }]) {
      await tags().fill("more");
      await button("Save settings").click();
      await says("Could not confirm the save. Try again.");
      await button("Remove tag more").click();
      expect(await page.locator("#settings-banner").textContent()).toBe("");
    }
    await says("edited");
    answer = { status: 302, headers: { location: "https://login.example.com/" } };
    await button("Save settings").click();
    await expect.poll(() => page.locator("body").innerText(), { timeout: 10_000 }).toBe("Sign in");
  });
});
