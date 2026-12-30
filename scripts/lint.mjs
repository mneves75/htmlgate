#!/usr/bin/env node
// The checks that need the whole repository. The code itself is checked by oxlint (.oxlintrc.json).
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { GLOBAL, help, OPTIONS } from "../packages/cli/src/commands.ts";
import { current, outdated } from "./sync-version.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DOCUMENT = /\.(?:md|mdx|mdc|rst|adoc)$|(?:^|\/)\.?(?:cursor|windsurf|cline)rules$/i;
const PROTECTED = [".scratch/x", ".instance/x.json", "docs/handoffs/x.md", "instance.json", "credentials.json", ".dev.vars", ".dev.vars.local", ".env", ".env.local"];
const PROTECTED_TRACKED = /(?:^|\/)(?:\.scratch\/|\.instance\/|instance\.json$|credentials\.json$|\.dev\.vars|\.env)|^docs\/handoffs\//;
// This repository is public, so a real address, team, account or token in it is a leak.
const PLACEHOLDER_HOST = /(?:^|\.)(?:example(?:\.(?:com?|org|net))?|test|invalid|htmlgate\.com|(?:company|domain|empresa|dominio)\.com)$/i;
const PUBLIC_DATA = [
  ["an email address", /[\w.%+-]+@([a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,})/gi, (host) => PLACEHOLDER_HOST.test(host) || host.endsWith(".cloudflareaccess.com")],
  ["a Zero Trust team", /([a-z0-9-]+)\.cloudflareaccess\.com/gi, (team) => ["team", "example", "other", "someone-else", "b"].includes(team)],
  ["a Cloudflare account ID", /(?<![0-9a-f])([0-9a-f]{32})(?![0-9a-f])/g, () => false],
  ["an htmlgate token", /(?<![A-Za-z0-9])(hg_[A-Za-z0-9]{40})(?![A-Za-z0-9])/g, () => false],
];
const SHARED_TOKENS = [
  "--ground", "--sunken", "--ink", "--muted", "--rule", "--board", "--board-edge", "--board-ink", "--board-dim", "--board-rule",
  "--cell", "--hinge", "--signal", "--signal-hover", "--signal-ink", "--public", "--radius", "--sans", "--mono",
];

const git = (root, ...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 2 ** 26 });
const read = (root, file) => readFileSync(join(root, file), "utf8");

/** GitHub's anchor for each heading outside code fences. */
function anchors(markdown) {
  const seen = new Map();
  return new Set(markdown.replace(/^(```|~~~)[\s\S]*?^\1/gm, "").split("\n").flatMap((line) => {
    const text = /^#{1,6}\s+(.+?)\s*#*$/.exec(line)?.[1].replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").trim().replace(/\s/g, "-");
    if (!text) return [];
    const n = seen.get(text) ?? 0;
    seen.set(text, n + 1);
    return [n ? `${text}-${n}` : text];
  }));
}

function* documents(root, files, limits) {
  for (const file of files.filter((f) => DOCUMENT.test(f))) {
    const text = read(root, file);
    const size = Buffer.byteLength(text);
    if (!Object.hasOwn(limits, file)) yield [file, "is not a document this repository keeps. Put the rule in code, a type, a test or a lint; a fact people need goes in a document listed in budgets.json."];
    else if (size > limits[file]) yield [file, `is ${size} B, over its ${limits[file]} B ceiling. ${file === "CHANGELOG.md" ? "Drop its oldest release, and let the last line link to the newest tag that has it." : "Cut text; the ceiling only goes down."}`];
    for (const [, target] of text.replace(/^(```|~~~)[\s\S]*?^\1|`[^`\n]*`/gm, "").matchAll(/\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)/g)) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
      const [path, anchor] = target.split("#");
      const to = path ? join(dirname(join(root, file)), path) : join(root, file);
      if (!existsSync(to)) yield [file, `links to ${target}, which does not exist.`];
      else if (anchor && to.endsWith(".md") && !anchors(readFileSync(to, "utf8")).has(anchor)) yield [file, `links to ${target}, but no heading there has that anchor.`];
    }
  }
  for (const file of Object.keys(limits)) if (!files.includes(file)) yield ["budgets.json", `lists ${file}, which does not exist.`];
}

/** The commands in a Markdown or HTML file's code: one string each, without comments. */
function shell(text) {
  const code = [...text.matchAll(/^```.*\n([\s\S]*?)^```|`([^`\n]+)`|<(code|pre)\b[^>]*>([\s\S]*?)<\/\3>/gm)].map((m) => m[1] ?? m[2] ?? m[4].replace(/<[^>]+>/g, ""));
  return code.flatMap((block) => block.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/\\\n/g, " ").replace(/(?:^|\s)#.*$/gm, "").split(/\n|&&|;| \| /)).map((line) => line.trim());
}

const cloudflare = () => new Set(["commands", "hand-written-commands"].flatMap((file) =>
  JSON.parse(readFileSync(join(ROOT, `node_modules/cf/dist/_meta/${file}.json`), "utf8")).commands.map(({ fullPath }) => fullPath.join(" "))));

/** The commands of a workflow: one string each. */
const steps = (text) => text.split(/\n|&|;|\(/).map((line) => line.replace(/^[\s-]*(?:run: )?/, "").trim());

/** The flags a script of this repository takes: those its usage lines name. */
const taken = (source) => new Set([...source.matchAll(/Usage:[^"`]*/g)].flatMap(([usage]) => usage.match(/--[a-z][a-z-]*/g) ?? []));

/** A command, or a flag of one, that a document, the landing or a workflow shows and nobody can run. */
function* commands(root, files) {
  const { scripts } = JSON.parse(read(root, "package.json"));
  for (const file of files.filter((f) => (DOCUMENT.test(f) && f !== "CHANGELOG.md") || /^site\/public\/.*\.html$|^\.github\/.*\.yml$/.test(f))) {
    for (const line of (file.endsWith(".yml") ? steps : shell)(read(root, file))) {
      const [, script, dashes] = /^(?:\w+=\S+ )*pnpm run ([\w:-]+)(?: (--)(?= ))?/.exec(line) ?? [];
      const [, cf] = /^(?:pnpm exec )?cf ((?:[a-z][a-z0-9-]*(?: |$))+)/.exec(line) ?? [];
      const [, verb] = /^htmlgate ([a-z]\S*|(?=-))/.exec(line) ?? [];
      const flags = [...line.matchAll(/(?<=\s\[?)--([a-z][a-z-]*)/g)].map(([, flag]) => flag);
      if (script && !scripts[script]) yield [file, `shows \`pnpm run ${script}\`, which package.json does not have.`];
      if (dashes) yield [file, `shows \`${line}\`, but pnpm passes the extra -- to the script. Drop it.`];
      if (cf && !cloudflare().has(cf.trim())) yield [file, `shows \`cf ${cf.trim()}\`, which the pinned cf does not have.`];
      if (verb && !Object.hasOwn(OPTIONS, verb)) yield [file, `shows \`htmlgate ${verb}\`, which is not a command.`];
      const source = script && /^node (\S+)/.exec(scripts[script] ?? "")?.[1];
      for (const flag of flags) {
        if (source && !taken(read(root, source)).has(`--${flag}`)) yield [file, `shows \`${line}\`, but ${source} has no --${flag}.`];
        if (verb !== undefined && !Object.hasOwn({ ...GLOBAL, ...OPTIONS[verb] }, flag)) yield [file, `shows \`${line}\`, but the command has no --${flag}.`];
      }
    }
  }
  for (const [verb, options] of Object.entries(OPTIONS)) {
    for (const [flag, { short }] of Object.entries(options)) if (!help("").includes(short ? ` [-${short} ` : `--${flag}`)) yield ["packages/cli/src/commands.ts", `does not mention --${flag} of ${verb} in its help.`];
  }
}

function* landing(root, limits) {
  for (const [file, { raw, gzip }] of Object.entries(limits)) {
    const bytes = existsSync(join(root, file)) ? readFileSync(join(root, file)) : null;
    if (!bytes) yield [file, "is missing, so its byte ceiling cannot be checked."];
    else if (bytes.length > raw) yield [file, `is ${bytes.length} B, over its ${raw} B ceiling.`];
    else if (gzipSync(bytes, { level: 9 }).length > gzip) yield [file, `is ${gzipSync(bytes, { level: 9 }).length} B gzipped, over its ${gzip} B ceiling.`];
  }
}

/** Every number in `was` that `now` raises or drops. */
function* raised(was, now, path = "") {
  for (const [key, value] of Object.entries(was)) {
    const at = path ? `${path} > ${key}` : key;
    if (typeof value === "object" && value !== null) yield* raised(value, now?.[key] ?? {}, at);
    else if (typeof value === "number" && !(typeof now?.[key] === "number" && now[key] <= value)) yield `${at}: ${value} became ${now?.[key] ?? "nothing"}`;
  }
}

/** Only the owner raises a ceiling, by merging over this finding: the comparison is with main, so nothing in a branch can turn it off. */
function* ratchet(root) {
  try { git(root, "rev-parse", "--verify", "--quiet", "origin/main"); } catch {
    if (process.env.CI) yield ["budgets.json", "cannot be compared with main. Fetch origin/main first."];
    return;
  }
  for (const file of ["budgets.json", "docs/perf/budgets.json"]) {
    let was;
    try { was = JSON.parse(git(root, "show", `origin/main:${file}`)); } catch { continue; }
    const now = existsSync(join(root, file)) ? JSON.parse(read(root, file)) : {};
    // A route that is gone takes its ceiling with it. test/route-costs.test.ts wants one for every route it measures.
    const waves = was.passFail?.d1WavesPerRoute ?? {};
    for (const route of Object.keys(waves)) if (typeof waves[route] === "number" && !read(root, "test/route-costs.test.ts").includes(`"${route}"`)) delete waves[route];
    const { documents: before = {}, ...ceilings } = was;
    for (const change of raised(ceilings, now)) yield [file, `raises a ceiling (${change}).`];
    const kept = Object.fromEntries(Object.entries(before).filter(([doc]) => Object.hasOwn(now.documents ?? {}, doc)));
    for (const change of raised(kept, now.documents)) yield [file, `raises a ceiling (${change}).`];
    const total = (limits) => Object.values(limits).reduce((sum, n) => sum + n, 0);
    if (total(now.documents ?? {}) > total(before) && Object.keys(before).length) yield [file, `allows ${total(now.documents)} B of documents, over main's ${total(before)} B. A new document needs room made elsewhere.`];
  }
}

function* publicData(root, files) {
  for (const file of files) {
    if (PROTECTED_TRACKED.test(file)) yield [file, "holds local or account data and must not be tracked."];
    if (/\.(?:mp4|jpe?g|png|tar|ico)$|^pnpm-lock\.yaml$/.test(file) || !existsSync(join(root, file))) continue;
    const text = read(root, file);
    for (const [what, pattern, allowed] of PUBLIC_DATA) {
      for (const match of text.matchAll(pattern)) {
        if (!allowed(match[1])) yield [`${file}:${text.slice(0, match.index).split("\n").length}`, `holds ${what} that is not a placeholder.`];
      }
    }
  }
  const ignored = new Set(git(root, "check-ignore", "--no-index", ...PROTECTED).trim().split("\n"));
  for (const path of PROTECTED) if (!ignored.has(path)) yield [".gitignore", `does not ignore ${path}.`];
}

/** What a file exports and no other file imports from it. A file that imports all of it uses each name that it holds. */
function* unusedExports(root, files) {
  const sources = new Map(files.filter((file) => /\.(?:ts|mjs)$/.test(file) && existsSync(join(root, file))).map((file) => [file, read(root, file)]));
  const used = new Set();
  for (const [file, text] of sources) {
    for (const [, what = "*", from] of text.matchAll(/\b(?:import|export)\b(?:([^"'`;()]*?)\bfrom\s*|\s*\(\s*)["']([^"'\n]+)["']/g)) {
      const source = [from, `${from}.ts`].map((path) => posix.join(posix.dirname(file), path)).find((path) => sources.has(path));
      const names = what.includes("*") ? text.match(/\w+/g) : [...what.matchAll(/[{,]\s*(?:type\s+)?(\w+)/g)].map(([, name]) => name);
      for (const name of names) used.add(`${source} ${name}`);
    }
  }
  for (const [file, text] of sources) {
    for (const [, name] of text.matchAll(/^export (?:async )?(?:const|function\*?|class|interface|type) (\w+)/gm)) {
      if (!used.has(`${file} ${name}`)) yield [file, `exports ${name}, which no other file imports.`];
    }
  }
}

function* toolchain(root, files) {
  const major = Number.parseInt(read(root, ".nvmrc"), 10);
  const engine = JSON.parse(read(root, "package.json")).engines?.node;
  if (engine !== `>=${major}.0.0 <${major + 1}.0.0`) yield ["package.json", `engines.node is ${engine}, but .nvmrc names Node ${major}.`];
  for (const file of files.filter((f) => /^\.github\/.*\.ya?ml$/.test(f))) {
    for (const [, action] of read(root, file).matchAll(/^\s*(?:- )?uses:\s*(\S+)/gm)) {
      if (!action.startsWith("./") && !/@[0-9a-f]{40}$/.test(action)) yield [file, `pins ${action} to a tag, which can be moved to other code. Use the full commit SHA.`];
    }
  }
}

/** The landing and the Instance are built apart and must look alike. */
function* designTokens(root) {
  const tokens = (css) => Object.fromEntries([...(/:root\s*\{([^}]+)\}/.exec(css)?.[1] ?? "").matchAll(/(--[\w-]+)\s*:\s*([^;]+)/g)]
    .map(([, name, value]) => [name, value.trim().replace(/\s+/g, " ").replace(/\s*,\s*/g, ",").replace(/\b0+(\.\d+)/g, "$1")]));
  const app = tokens(read(root, "src/ui/base.css"));
  const site = tokens(read(root, "site/public/style.css"));
  for (const [a, b] of [...SHARED_TOKENS.map((name) => [name, name]), ["--focus-ground", "--focus"]]) {
    if (app[a] === undefined || app[a] !== site[b]) yield ["site/public/style.css", `${b} is ${site[b]}, but src/ui/base.css has ${a}: ${app[a]}.`];
  }
}

function* release(root) {
  const { version, date } = current(root);
  for (const [file] of outdated(root, version, date)) yield [file, `does not spell version ${version} of ${date}. Run pnpm run version:sync ${version} ${date}.`];
}

export function lintRepo(root = ROOT) {
  const files = git(root, "ls-files", "-z", "--cached", "--others", "--exclude-standard").split("\0").filter(Boolean);
  const budgets = JSON.parse(read(root, "budgets.json"));
  return [
    ...documents(root, files, budgets.documents), ...commands(root, files), ...landing(root, budgets.landing), ...ratchet(root), ...publicData(root, files),
    ...unusedExports(root, files), ...toolchain(root, files), ...designTokens(root), ...release(root),
  ].map(([file, message]) => `${file} ${message}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const findings = lintRepo();
  for (const finding of findings) console.error(finding);
  process.exitCode = findings.length ? 1 : 0;
}
