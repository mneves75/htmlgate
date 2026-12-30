import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { homePage, notFoundPage, shareSettingsPage, tokensPage, viewerPage } from "../src/pages";
import { RELEASE_DATE } from "../src/version";

const { version } = JSON.parse(readFileSync("package.json", "utf8")) as { version: string };
const visitor = { email: "author@example.com", isAuthor: true, origin: "https://instance.example", lang: "en" } as const;
const expectedVerHtml = `htmlgate ${version} · <time datetime="${RELEASE_DATE}">${RELEASE_DATE}</time>`;

describe("the version and release date an Instance page shows", () => {
  test.each(["en", "pt-BR"] as const)("the not-found page shows version and release date (%s)", async (lang) => {
    const { body } = await notFoundPage(lang, { home: "author" });
    expect(body).toContain(`<p class="ver">${expectedVerHtml}</p>`);
    expect(body.match(/htmlgate \d+\.\d+\.\d+/g) ?? []).toHaveLength(1);
  });

  test("the home, settings and token pages carry version and release date in their footer", async () => {
    const home = await homePage(visitor, { total: 0, publicTotal: 0, shares: [] });
    expect(home.body).toContain(`<footer class="foot">${expectedVerHtml}</footer>`);
    const settings = await shareSettingsPage(visitor, "AAAAAAAAAAAA", { visibility: "gated", emails: [], tags: {} });
    expect(settings.body).toContain(`<footer class="foot">${expectedVerHtml}</footer>`);
    const tokens = await tokensPage(visitor, []);
    expect(tokens.body).toContain(`<footer class="foot">${expectedVerHtml}</footer>`);
  });

  test("a viewer page carries version and release date in the bar, not over the Share", async () => {
    const share = { slug: "AAAAAAAAAAAA", title: "Report", public: 1, updated_at: 0, expires_at: null };
    const { body } = await viewerPage("en", share, "p", 1, [1], 1);
    expect(body).toContain(`<span class="ver">v${version} · <time datetime="${RELEASE_DATE}">${RELEASE_DATE}</time></span>`);
    expect(body).not.toContain('<footer class="foot">');
  });
});

test("the CLI is private, so it cannot be published to a registry by accident", () => {
  expect(JSON.parse(readFileSync("packages/cli/package.json", "utf8"))).toMatchObject({ private: true, version });
});
