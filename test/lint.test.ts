// Every violation planted here is one a past change made. `pnpm run lint` checks the repository itself.
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
// @ts-expect-error plain JavaScript module
import { lintRepo } from "../scripts/lint.mjs";
// @ts-expect-error plain JavaScript module
import { current, outdated } from "../scripts/sync-version.mjs";

let root: string;
const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: root, encoding: "utf8" });

/** Writes `text`, or what it makes of the file's own text. */
function plant(file: string, text: string | ((was: string) => string)) {
  const at = join(root, file);
  mkdirSync(dirname(at), { recursive: true });
  writeFileSync(at, typeof text === "string" ? text : text(readFileSync(at, "utf8")));
}

const replace = (from: string | RegExp, to: string) => (was: string) => {
  expect(was).toMatch(from);
  return was.replace(from, to);
};

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "htmlgate-lint-"));
  const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { encoding: "utf8" }).split("\0");
  for (const file of files.filter((f) => f && existsSync(f) && !/\.(?:mp4|png)$/.test(f))) cpSync(file, join(root, file), { recursive: true });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-qm", "main");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const planted: [file: string, text: string | ((was: string) => string), findings: RegExp[]][] = [
  ["docs/plan.md", "[a](MISSING.md) [b](../README.md#no-such-heading) [ok](../README.md) `[x](y)`\n\n```md\n[code](NOWHERE.md)\n```\n", [
    /^docs\/plan\.md is not a document this repository keeps/, /^docs\/plan\.md links to MISSING\.md/, /^docs\/plan\.md links to \.\.\/README\.md#no-such-heading/,
  ]],
  ["SECURITY.md", (was) => was.slice(0, 200) + "\n`pnpm run nope` `pnpm run setup --json` `pnpm run setup --rotate-ticket` `htmlgate nope` `htmlgate list --nope` `htmlgate --help`\n", [
    /^SECURITY\.md shows `pnpm run nope`, which package\.json/, // The script has both of these words, but takes neither.
    /^SECURITY\.md shows `pnpm run setup --json`, but scripts\/setup\.mjs has no --json\.$/, /^SECURITY\.md shows `pnpm run setup --rotate-ticket`, but scripts\/setup\.mjs has no --rotate-ticket\.$/,
    /^SECURITY\.md shows `htmlgate nope`, which is not a command/, /^SECURITY\.md shows `htmlgate list --nope`, but the command has no --nope/,
  ]],
  [".github/workflows/release-validation.yml", (was) => was.replace("- run: pnpm run bench", "- run: pnpm run nope"), [/^\.github\/workflows\/release-validation\.yml shows .pnpm run nope., which package\.json/]],
  [".cursorrules", "Be careful.\n", [/^\.cursorrules is not a document/]],
  ["README.md", (was) => was + "word ".repeat(20_000), [/^README\.md is \d+ B, over its \d+ B ceiling/]],
  ["site/public/index.html", (was) => was + `<!--${" ".repeat(9000)}-->`, [/^site\/public\/index\.html is \d+ B, over its 18000 B/]],
  ["site/public/en/privacy/index.html", (was) => was + `<!--${randomBytes(3750).toString("base64")}-->`, [/^site\/public\/en\/privacy\/index\.html is \d+ B gzipped, over its 6000 B/]],
  ["budgets.json", (was) => {
    const budgets = JSON.parse(was);
    budgets.landing["site/public/style.css"].raw++;
    budgets.pages["GET /"] = null;
    budgets.documents["CONTRIBUTING.md"]++;
    return JSON.stringify(budgets);
  }, [
    /^budgets\.json raises a ceiling \(landing > site\/public\/style\.css > raw: 20000 became 20001\)/,
    /^budgets\.json raises a ceiling \(pages > GET \/: \d+ became nothing\)/,
    /^budgets\.json raises a ceiling \(CONTRIBUTING\.md: \d+ became \d+\)/, /^budgets\.json allows \d+ B of documents, over main's/,
  ]],
  ["docs/perf/budgets.json", (was) => was.replace('"labPageLoadP95Ms": { "limit": 50,', '"labPageLoadP95Ms": {').replace('"GET /metrics": 1, ', ""), [
    /^docs\/perf\/budgets\.json raises a ceiling \(.*labPageLoadP95Ms > limit: 50 became nothing\)/, /^docs\/perf\/budgets\.json raises a ceiling \(.*GET \/metrics: 1 became nothing\)/,
  ]],
  // Others export and import these names, and this file holds them, but nothing takes them from there.
  ["src/version.ts", (was) => was + "export const compressed = 1;\nexport type Env = string;\n", [/^src\/version\.ts exports compressed, which no other file imports\.$/, /^src\/version\.ts exports Env, which/]],
  [".gitignore", (was) => was + "!.env\n", [/^\.gitignore does not ignore \.env\.$/]],
  [".instance/production.json", "{}\n", [/^\.instance\/production\.json holds local or account data/]],
  ["src/leak.txt", [["dev", "company-name.com.br"].join("@"), ["real-team", "cloudflareaccess", "com"].join("."), "0123456789abcdef".repeat(2), `hg_${"a1B2".repeat(10)}`, "you@example.com team.cloudflareaccess.com"].join("\n"), [
    /^src\/leak\.txt:1 holds an email address/, /^src\/leak\.txt:2 holds a Zero Trust team/, /^src\/leak\.txt:3 holds a Cloudflare account ID/, /^src\/leak\.txt:4 holds an htmlgate token/,
  ]],
  ["src/ø.txt", `hg_${"a1B2".repeat(10)}`, [/^src\/ø\.txt:1 holds an htmlgate token/]],
  [".nvmrc", "24.0.0\n", [/^package\.json engines\.node is .* but \.nvmrc names Node 24/]],
  [".github/workflows/release-validation.yml", replace(/actions\/checkout@[0-9a-f]{40}/, "actions/checkout@v7"), [/^\.github\/workflows\/release-validation\.yml pins actions\/checkout@v7 to a tag/]],
  ["site/public/style.css", replace(/--signal:\s*[^;]+/, "--signal:red"), [/^site\/public\/style\.css --signal is red, but src\/ui\/base\.css has/]],
  ["site/public/404.html", replace(/<span class="version">[^<]+/, '<span class="version">0.0.0'), [/^site\/public\/404\.html does not spell version/]],
  ["CHANGELOG.md", replace(/ - \d{4}-\d{2}-\d{2}$/m, " - 2030-01-02"), [/^CHANGELOG\.md does not spell version/]],
];

test("the repository linter reports each planted violation, and nothing else", () => {
  expect(lintRepo(root)).toEqual([]);
  for (const [file, text] of planted) plant(file, text);
  git("add", "-f", ".instance/production.json");
  const found: string[] = lintRepo(root);
  const wanted = planted.flatMap(([, , findings]) => findings);
  for (const finding of wanted) expect(found).toContainEqual(expect.stringMatching(finding));
  expect(found).toHaveLength(wanted.length);
  git("reset", "-q", "--hard", "origin/main");
  git("clean", "-qfd");
});

test("a ceiling goes only with the route it is for, never with a document, and CI must have main to compare with", () => {
  plant("test/route-costs.test.ts", replace(/"GET \/metrics"/g, '"GET /boards"'));
  plant("docs/perf/budgets.json", replace('"GET /metrics": 1, ', '"GET /boards": 1, '));
  expect(lintRepo(root)).toEqual([]);
  plant("budgets.json", (was) => JSON.stringify({ ...JSON.parse(was), landing: {} }));
  expect(lintRepo(root)).toContainEqual(expect.stringMatching(/^budgets\.json raises a ceiling \(landing > site\/public\/index\.html > raw: 18000 became nothing\)/));
  git("checkout", "-q", ".");
  git("update-ref", "-d", "refs/remotes/origin/main");
  const ci = process.env.CI;
  try {
    process.env.CI = "true";
    expect(lintRepo(root)).toEqual([expect.stringMatching(/^budgets\.json cannot be compared with main/)]);
  } finally {
    if (ci === undefined) delete process.env.CI;
    else process.env.CI = ci;
    git("update-ref", "refs/remotes/origin/main", "HEAD");
  }
});

test("oxlint refuses what the types cannot: raw responses, unbounded requests, unproven identity, unlocalised numbers, lost promises, imports Node cannot load", () => {
  const code: [string, string, string[]][] = [
    ["src/planted.ts", [
      "export const a = (b: string) => new Response(b);",
      "export const b = () => Response.json({});",
      "export const c = () => fetch('https://a.example');",
      "export const d = (ctx: { access?: string }) => ctx.access ?? ctx['access'];",
      "export const e = (x: any) => x;",
      "// @ts-ignore",
      "export const f = (r: Response): Response => r;",
      "export const g = () => { Promise.resolve(); };",
      "export * from './file';",
      `export const h = 'up to \${LIMIT} days';`,
      "export * from './file.js';",
    ].join("\n"), ["1 no-restricted-globals", "2 no-restricted-globals", "3 no-restricted-globals", "4 no-restricted-properties", "4 no-restricted-properties", "5 no-explicit-any", "6 ban-ts-comment", "8 no-floating-promises", "9 extensions", "10 no-template-curly-in-string", "11 no-restricted-imports"]],
    ["scripts/planted.mjs", "export const a = () => fetch('https://a.example');\n", ["1 no-restricted-globals"]],
    ["packages/cli/src/planted.ts", "export const a = () => fetch('https://a.example');\n", ["1 no-restricted-globals"]],
    ["src/ui/planted.ts", "export const a = (n: number) => n.toFixed(1);\n", ["1 no-restricted-properties"]],
  ];
  // The packages that name the real one's types are not in this copy.
  plant("tsconfig.json", JSON.stringify({ compilerOptions: { target: "es2024", strict: true }, include: ["src"] }));
  for (const [file, text] of code) plant(file, text);
  const { stdout } = spawnSync(join(process.cwd(), "node_modules/.bin/oxlint"), ["--type-aware", "--format", "unix", ...code.map(([file]) => file)], { cwd: root, encoding: "utf8" });
  const found = [...stdout.matchAll(/^(\S+?):(\d+):\d+: .*\[Error\/[\w-]+\(([\w-]+)\)\]$/gm)].map(([, file, line, rule]) => `${file} ${line} ${rule}`);
  expect(found.sort()).toEqual(code.flatMap(([file, , rules]) => rules.map((rule) => `${file} ${rule}`)).sort());
});

test("a new version is written everywhere or nowhere, and has its section in the changelog first", () => {
  expect(() => outdated(root, "9.9.9", "2030-01-02")).toThrow(/^CHANGELOG\.md must match/);
  plant("CHANGELOG.md", replace("## [", "## [9.9.9] - unreleased\n\n## ["));
  const files = outdated(root, "9.9.9", "2030-01-02").map(([file]: [string]) => file);
  expect(files).toHaveLength(10);
  // The command itself, in two places that are never on the same day.
  const [west, east] = ["Etc/GMT+12", "Pacific/Kiritimati"].map((TZ) => {
    execFileSync(process.execPath, ["scripts/sync-version.mjs", "9.9.9"], { cwd: root, env: { ...process.env, TZ } });
    return current(root).date;
  });
  expect(west < east, `${west} and ${east}`).toBe(true);
  expect(outdated(root, "9.9.9", east)).toEqual([]);
  plant("site/public/404.html", "<!doctype html>");
  expect(() => outdated(root, "10.0.0", "2030-01-02")).toThrow(/site\/public\/404\.html must match/);
  // The tag is v<version>, and Homebrew reads the version from it.
  for (const version of ["10.0", "v10.0.0", "10.0.0-beta.1", "10.0.01", "10.0.0\n"]) expect(() => outdated(root, version, "2030-01-02"), version).toThrow(/is not a version/);
  for (const day of ["02/01/2030", "2030-02-31", "2030-01-02[u-ca=gregory]"]) expect(() => outdated(root, "10.0.0", day), day).toThrow(/is not a version/);
});
