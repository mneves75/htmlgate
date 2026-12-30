import { describe, expect, it } from "vitest";
import { homePage, shareSettingsPage } from "../src/pages";
import { readShareSettingsForm } from "../src/share-settings";

const slug = "AbCdEf123456";
const visitor = { email: "author@example.test", isAuthor: true, origin: "https://instance.example.test", lang: "en" } as const;
const form = (fields: Record<string, string>) => new Request(`${visitor.origin}/shares/${slug}/settings`, {
  method: "POST",
  body: new URLSearchParams(fields),
});

describe("Share settings form", () => {
  it("renders bilingual settings with strict same-origin CSP, escaped SSR values, and escaped boot JSON", async () => {
    for (const [lang, title] of [["en", "Link settings"], ["pt-BR", "Configurações do link"]] as const) {
      const page = await shareSettingsPage({ ...visitor, lang }, slug, {
        visibility: "gated", emails: ["reader@example.test"], tags: { status: "</textarea></script>" },
      });
      expect(page.body).toContain(title);
      expect(page.body).toContain('value="gated" checked');
      expect(page.body).toContain("&lt;/textarea&gt;&lt;/script&gt;");
      expect(page.body).toContain("\\u003c/textarea\\u003e\\u003c/script\\u003e");
      expect(page.body).toContain(`action="/shares/${slug}/settings"`);
      expect(page.body).toMatch(/<script type="module" src="\/assets\/app\.[0-9a-f]{12}\.js"><\/script>/);
      expect(page.csp).toContain("default-src 'none'");
      expect(page.csp).toContain("script-src 'self'");
      expect(page.csp).not.toMatch(/unsafe-inline|unsafe-eval/);
    }
  });

  it("links the owned Share to its settings from the author home", async () => {
    const page = await homePage(visitor, { total: 1, publicTotal: 0, shares: [{
      slug, title: "Report", public: 0, latest_version: 1, updated_at: 0, changed_by_name: null,
    }] });
    expect(page.body).toContain(`href="/shares/${slug}/settings"`);
    expect((await homePage({ ...visitor, isAuthor: false }, null)).body).not.toContain("/settings");
  });

  it("preserves key/value tags and sends explicit clears", async () => {
    expect(await readShareSettingsForm(form({
      visibility: "restricted", emails: "one@example.test\r\n\r\ntwo@example.test", tags: '{"status":"a=b\\nline"}', revision: "1000",
    }))).toEqual({ visibility: "restricted", emails: ["one@example.test", "two@example.test"], tags: { status: "a=b\nline" }, revision: "1000" });
    expect(await readShareSettingsForm(form({ visibility: "private", emails: "", tags: "", revision: "1001" }))).toEqual({
      visibility: "private", emails: [], tags: {}, revision: "1001",
    });
  });

  it("rejects missing, malformed, ambiguous and oversized form data", async () => {
    expect(await readShareSettingsForm(form({ visibility: "private" }))).toBe(400);
    expect(await readShareSettingsForm(form({ visibility: "private", emails: "", tags: "{}" }))).toBe(400);
    expect(await readShareSettingsForm(form({ visibility: "private", emails: "", tags: "[]", revision: "1" }))).toBe(400);
    expect(await readShareSettingsForm(form({ visibility: "private", emails: "", tags: "x".repeat(102_400), revision: "1" }))).toBe(413);
    const duplicate = new Request(visitor.origin, { method: "POST", body: new URLSearchParams("visibility=private&visibility=public&emails=&tags=&revision=1") });
    expect(await readShareSettingsForm(duplicate)).toBe(400);
    // A 16-digit revision past MAX_SAFE_INTEGER would compare equal to its neighbour; deep tags are refused unparsed.
    expect(await readShareSettingsForm(form({ visibility: "private", emails: "", tags: "{}", revision: "9999999999999999" }))).toBe(400);
    expect(await readShareSettingsForm(form({ visibility: "private", emails: "", tags: "[".repeat(20) + "1" + "]".repeat(20), revision: "1" }))).toBe(400);
  });
});
