#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const LANDING_VERSION_FILES = [
  "site/public/index.html",
  "site/public/en/index.html",
  "site/public/privacidade/index.html",
  "site/public/en/privacy/index.html",
  "site/public/404.html",
];

const SEMVER = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-beta\.(?:0|[1-9]\d*))?$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function checkVersionSync(root = ROOT) {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const version = pkg.version;
  if (typeof version !== "string" || !SEMVER.test(version)) {
    return { version: String(version), mismatches: [`package.json: invalid version "${version}"`] };
  }
  const mismatches = [];
  const cliPkg = JSON.parse(readFileSync(join(root, "packages/cli/package.json"), "utf8"));
  if (cliPkg.version !== version) {
    mismatches.push(`packages/cli/package.json has "${cliPkg.version}", expected "${version}"`);
  }
  const srcVersion = readFileSync(join(root, "src/version.ts"), "utf8");
  const versionMatch = /export const VERSION = "([^"]+)";/.exec(srcVersion);
  if (versionMatch?.[1] !== version) {
    mismatches.push(`src/version.ts has "${versionMatch?.[1] ?? "missing"}", expected "${version}"`);
  }
  const dateMatch = /export const RELEASE_DATE = "([^"]+)";/.exec(srcVersion);
  const releaseDate = dateMatch?.[1];
  if (!releaseDate || !ISO_DATE.test(releaseDate)) {
    mismatches.push(`src/version.ts has invalid RELEASE_DATE "${releaseDate ?? "missing"}"`);
  }
  for (const rel of LANDING_VERSION_FILES) {
    const html = readFileSync(join(root, rel), "utf8");
    const spans = [...html.matchAll(/<span class="version">([^<]+)<\/span>/g)];
    if (spans.length !== 1 || spans[0][1] !== version) {
      mismatches.push(`${rel} has ${spans.length === 1 ? `"${spans[0][1]}"` : `${spans.length} version spans`}, expected "${version}"`);
    }
    if (releaseDate && ISO_DATE.test(releaseDate)) {
      const dates = [...html.matchAll(/<time class="release-date" datetime="([^"]+)">([^<]+)<\/time>/g)];
      if (dates.length !== 1 || dates[0][1] !== releaseDate || dates[0][2] !== releaseDate) {
        mismatches.push(`${rel} has ${dates.length === 1 ? `"${dates[0][1]}"` : `${dates.length} release-date tags`}, expected "${releaseDate}"`);
      }
    }
  }
  const formula = readFileSync(join(root, "Formula/htmlgate.rb"), "utf8");
  const formulaMatch = /^  version "([^"\r\n]+)"$/m.exec(formula);
  if (formulaMatch?.[1] !== version) {
    mismatches.push(`Formula/htmlgate.rb has "${formulaMatch?.[1] ?? "missing"}", expected "${version}"`);
  }
  return { version, mismatches };
}

export function syncVersion(root = ROOT, targetVersion, targetDate) {
  const pkgPath = join(root, "package.json");
  const pkgText = readFileSync(pkgPath, "utf8");
  const pkg = JSON.parse(pkgText);
  if (typeof pkg?.version !== "string") {
    throw new Error('package.json must contain a top-level string "version" field.');
  }
  const version = targetVersion ?? pkg.version;
  if (typeof version !== "string" || !SEMVER.test(version)) {
    throw new Error(`Invalid version "${version}". Expected X.Y.Z or X.Y.Z-beta.N.`);
  }
  const srcVersionText = readFileSync(join(root, "src/version.ts"), "utf8");
  const currentDate = /export const RELEASE_DATE = "([^"]+)";/.exec(srcVersionText)?.[1];
  const releaseDate = targetDate ?? currentDate ?? new Date().toISOString().slice(0, 10);
  if (!ISO_DATE.test(releaseDate)) {
    throw new Error(`Invalid release date "${releaseDate}". Expected YYYY-MM-DD.`);
  }
  const plan = [];
  const stage = (rel, current, pattern, replacement, label) => {
    const matches = current.match(pattern);
    if (!matches || matches.length !== 1) {
      throw new Error(`${rel} must contain exactly one ${label} (found ${matches?.length ?? 0}).`);
    }
    const next = current.replace(pattern, replacement);
    plan.push({ rel, full: join(root, rel), current, next });
  };
  stage("package.json", pkgText, /"version":\s*"[^"]+"/g, `"version": "${version}"`, '"version" field');
  const cliText = readFileSync(join(root, "packages/cli/package.json"), "utf8");
  const cliPkg = JSON.parse(cliText);
  if (typeof cliPkg?.version !== "string") {
    throw new Error('packages/cli/package.json must contain a valid JSON string "version" field.');
  }
  stage("packages/cli/package.json", cliText, /"version":\s*"[^"]+"/g, `"version": "${version}"`, '"version" field');
  let nextSrcVersion = srcVersionText;
  const verMatches = nextSrcVersion.match(/export const VERSION = "[^"]+";/g);
  if (!verMatches || verMatches.length !== 1) throw new Error("src/version.ts must contain exactly one VERSION export.");
  nextSrcVersion = nextSrcVersion.replace(/export const VERSION = "[^"]+";/g, `export const VERSION = "${version}";`);
  const dateMatches = nextSrcVersion.match(/export const RELEASE_DATE = "[^"]+";/g);
  if (!dateMatches || dateMatches.length !== 1) throw new Error("src/version.ts must contain exactly one RELEASE_DATE export.");
  nextSrcVersion = nextSrcVersion.replace(/export const RELEASE_DATE = "[^"]+";/g, `export const RELEASE_DATE = "${releaseDate}";`);
  plan.push({ rel: "src/version.ts", full: join(root, "src/version.ts"), current: srcVersionText, next: nextSrcVersion });
  for (const rel of LANDING_VERSION_FILES) {
    const html = readFileSync(join(root, rel), "utf8");
    const verTags = html.match(/<span class="version">[^<]+<\/span>/g);
    if (!verTags || verTags.length !== 1) throw new Error(`${rel} must contain exactly one <span class="version"> tag.`);
    const dateTags = html.match(/<time class="release-date" datetime="[^"]+">[^<]+<\/time>/g);
    if (!dateTags || dateTags.length !== 1) throw new Error(`${rel} must contain exactly one <time class="release-date"> tag.`);
    const nextHtml = html
      .replace(/<span class="version">[^<]+<\/span>/g, `<span class="version">${version}</span>`)
      .replace(/<time class="release-date" datetime="[^"]+">[^<]+<\/time>/g, `<time class="release-date" datetime="${releaseDate}">${releaseDate}</time>`);
    plan.push({ rel, full: join(root, rel), current: html, next: nextHtml });
  }
  const formula = readFileSync(join(root, "Formula/htmlgate.rb"), "utf8");
  const formulaMatches = formula.match(/^  version "[^"\r\n]+"$/gm);
  if (!formulaMatches || formulaMatches.length !== 1) {
    throw new Error(`Formula/htmlgate.rb must contain exactly one version line (found ${formulaMatches?.length ?? 0}).`);
  }
  const updated = [];
  for (const item of plan) {
    if (item.current !== item.next) {
      writeFileSync(item.full, item.next);
      updated.push(item.rel);
    }
  }
  return { version, updated };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.includes("--check")) {
    const { version, mismatches } = checkVersionSync(ROOT);
    if (mismatches.length) {
      for (const m of mismatches) console.error(`version-in-sync: ${m}. Fix: run \`pnpm run version:sync && pnpm run cli:formula\`.`);
      process.exit(1);
    }
    console.log(`Version ${version} is synchronized across all packages, pages and formula.`);
  } else {
    const positional = args.filter((a) => !a.startsWith("-"));
    const target = positional[0];
    const targetDate = positional[1];
    const { version, updated } = syncVersion(ROOT, target, targetDate);
    console.log(updated.length ? `Synced version ${version} to: ${updated.join(", ")}. Run \`pnpm run cli:formula\` next.` : `Version ${version} already synced.`);
  }
}
