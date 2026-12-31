#!/usr/bin/env node
// Writes a version and its release date everywhere they are spelled.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PAGES = ["index.html", "en/index.html", "privacidade/index.html", "en/privacy/index.html", "404.html"].map((page) => `site/public/${page}`);

/** Every place that spells the version or its date. Each pattern matches once in its file and captures what surrounds the value. */
const places = (version, date) => [
  ["package.json", /^( {2}"version": ")[^"]+(",)$/gm, version],
  ["packages/cli/package.json", /^( {2}"version": ")[^"]+(",)$/gm, version],
  ["Formula/htmlgate.rb", /^( {2}url .*, tag: "v)[^"]+(")$/gm, version],
  ["src/version.ts", /^(export const VERSION = ")[^"]+(";)$/gm, version],
  ["src/version.ts", /^(export const RELEASE_DATE = ")[^"]+(";)$/gm, date],
  ...PAGES.flatMap((page) => [
    [page, /(<span class="version">)[^<]+(<\/span>)/g, version],
    [page, /(<time class="release-date" datetime=")[^"]+(">)/g, date],
    [page, /(<time class="release-date"[^>]*>)[^<]+(<\/time>)/g, date],
  ]),
  // A version gets its section in the changelog before it is released.
  ["CHANGELOG.md", new RegExp(`^(## \\[${version.replaceAll(".", "\\.")}\\] - )\\S+()$`, "gm"), date],
];

export const current = (root) => ({
  version: JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version,
  date: /RELEASE_DATE = "([^"]+)"/.exec(readFileSync(join(root, "src/version.ts"), "utf8"))?.[1],
});

const isDay = (text) => { try { return /^\d{4}-\d{2}-\d{2}$/.test(text) && Temporal.PlainDate.from(text).toString() === text; } catch { return false; } };

/** The files that do not spell this version and date, each with the text it should have. Throws before it returns a partial list. */
export function outdated(root, version, date) {
  if (!/^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/.test(version) || !isDay(date)) throw new Error(`"${version}" of "${date}" is not a version and its release date.`);
  const files = new Map();
  for (const [file, pattern, value] of places(version, date)) {
    const { was, now } = files.get(file) ?? { was: readFileSync(join(root, file), "utf8") };
    const text = now ?? was;
    const found = text.match(pattern)?.length ?? 0;
    if (found !== 1) throw new Error(`${file} must match ${pattern} once, not ${found} times.`);
    files.set(file, { was, now: text.replace(pattern, (_, before, after) => before + value + after) });
  }
  return [...files].filter(([, { was, now }]) => was !== now).map(([file, { now }]) => [file, now]);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Today where the person is. In UTC an evening in Brazil is tomorrow already.
  const [version = "", date = Temporal.Now.plainDateISO().toString()] = process.argv.slice(2);
  try {
    for (const [file, text] of outdated(ROOT, version, date)) {
      writeFileSync(join(ROOT, file), text);
      console.log(file);
    }
  } catch (e) {
    console.error(`${e.message}\nUsage: pnpm run version:sync <version> [YYYY-MM-DD]`);
    process.exitCode = 1;
  }
}
