import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { notFoundPage, readerPage, viewerPage } from "../src/pages";
import { RELEASE_DATE } from "../src/version";

const { version } = JSON.parse(readFileSync("package.json", "utf8")) as { version: string };
const release = `${version} · <time datetime="${RELEASE_DATE}">${RELEASE_DATE}</time>`;

test.each(["en", "pt-BR"] as const)("every page of an Instance shows its version and release date once (%s)", (lang) => {
  const share = { slug: "AAAAAAAAAAAA", title: "Report", description: null, public: 1, read_scope: null, updated_at: 0, expires_at: null, latest_version: 1 };
  const pages = [
    // The viewer has it in its bar, not over the Share.
    [viewerPage(lang, { prefix: "p", share, n: 1, versions: [1], origin: "https://instance.example", frame: "/p/AAAAAAAAAAAA/raw?v=1" }), `<span class="ver">v${release}</span>`],
    [readerPage({ email: "reader@example.com", isAuthor: false, origin: "https://instance.example", lang }), `<footer class="foot" id="end">htmlgate ${release}</footer>`],
    [notFoundPage(lang), `<p class="ver">htmlgate ${release}</p>`],
  ] as const;
  for (const [{ body }, text] of pages) {
    expect(body).toContain(text);
    expect(body.split(RELEASE_DATE)).toHaveLength(3);
  }
});

test("the CLI is private, so it cannot be published to a registry by accident", () => {
  expect(JSON.parse(readFileSync("packages/cli/package.json", "utf8"))).toMatchObject({ private: true, version });
});
