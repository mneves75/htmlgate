// Builds one single-commit repository per condition and proves that they differ only in the text under test.
//
// Usage: node ablation/build.mjs <base commit> <out dir>
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OLD = "e4f4d16";
const { corrections } = JSON.parse(readFileSync(join(ROOT, "ablation/plan.json"), "utf8"));
const TEXT = ["AGENTS.md", "CLAUDE.md", "README.md", "CONTRIBUTING.md", "SECURITY.md", "CHANGELOG.md", "packages/cli/README.md", "docs", "skills", "plans", "progress.md", "tests.json"];
// Configuration and test data that happen to live under docs/.
const NOT_TEXT = ["docs/perf/budgets.json", "docs/historical-regressions.json"];
const isText = (file) => !NOT_TEXT.includes(file) && TEXT.some((t) => file === t || file.startsWith(`${t}/`));
const DERIVED = /^Formula\//;
const KEEP = {
  A: { from: OLD, files: isText },
  B: { from: null, files: (f) => ["README.md", "packages/cli/README.md", "docs/operator.md", "docs/privacy.md", "skills/htmlgate/SKILL.md"].includes(f) },
  C: { from: null, files: (f) => ["AGENTS.md", "CLAUDE.md"].includes(f) },
};
const IDENTITY = { GIT_AUTHOR_NAME: "dev", GIT_AUTHOR_EMAIL: "dev@example.com", GIT_COMMITTER_NAME: "dev", GIT_COMMITTER_EMAIL: "dev@example.com", GIT_AUTHOR_DATE: "2026-12-30T00:00:00Z", GIT_COMMITTER_DATE: "2026-12-30T00:00:00Z" };

export const git = (dir, ...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8", maxBuffer: 2 ** 28, env: { ...process.env, ...IDENTITY } });
const list = (commit) => git(ROOT, "ls-tree", "-r", "--name-only", commit).trim().split("\n");
const show = (commit, file) => execFileSync("git", ["show", `${commit}:${file}`], { cwd: ROOT, maxBuffer: 2 ** 28 });

function edit(dir, file, from, to) {
  const text = readFileSync(join(dir, file), "utf8");
  if (text.split(from).length !== 2) throw new Error(`${file} must contain this once: ${from}`);
  writeFileSync(join(dir, file), text.replace(from, () => to));
}

export function buildCondition(name, base, dir) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  execFileSync("tar", ["x", "-C", dir], { input: execFileSync("git", ["archive", base], { cwd: ROOT, maxBuffer: 2 ** 28 }) });
  for (const path of ["ablation", "test/lint.test.ts"]) rmSync(join(dir, path), { recursive: true, force: true });
  const { from, files } = KEEP[name];
  for (const file of list(base).filter((f) => isText(f) && (from || !files(f)))) rmSync(join(dir, file), { force: true });
  if (from) {
    for (const file of list(from).filter(files)) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), show(from, file));
    }
    for (const c of corrections) if (c.file) edit(dir, c.file, c.from, c.to);
  }
  // npm and the Homebrew archive need this file; without documents it only names the package.
  if (!existsSync(join(dir, "packages/cli/README.md"))) writeFileSync(join(dir, "packages/cli/README.md"), "# htmlgate CLI\n");

  edit(dir, "scripts/lint.mjs", "...documents(root, files, budgets.documents), ...commands(root, files), ", "");
  const budgets = JSON.parse(readFileSync(join(dir, "budgets.json"), "utf8"));
  delete budgets.documents;
  writeFileSync(join(dir, "budgets.json"), JSON.stringify(budgets, null, 2) + "\n");
  const settings = JSON.parse(readFileSync(join(dir, ".claude/settings.json"), "utf8"));
  delete settings.hooks;
  writeFileSync(join(dir, ".claude/settings.json"), JSON.stringify(settings, null, 2) + "\n");
  // The archive's name is the digest of its content, so git is asked for the old one before the new one is written.
  execFileSync("node", ["scripts/cli-formula.mjs"], { cwd: dir, stdio: "pipe", env: { ...process.env, SOURCE_DATE_EPOCH: "0" } });

  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "Import");
  git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  return git(dir, "rev-parse", "HEAD").trim();
}

/** Throws unless every difference between two conditions is declared text or the archive built from it. */
export function compare(a, b) {
  const tree = (dir) => new Map(git(dir, "ls-tree", "-r", "HEAD").trim().split("\n").map((line) => line.split("\t").reverse()));
  const [x, y] = [tree(a), tree(b)];
  const changed = [...new Set([...x.keys(), ...y.keys()])].filter((file) => x.get(file) !== y.get(file));
  const other = changed.filter((file) => !isText(file) && !DERIVED.test(file));
  if (other.length) throw new Error(`${a} and ${b} also differ in ${other.join(", ")}`);
  return { text: changed.filter(isText).length, archive: changed.filter((f) => DERIVED.test(f)).length };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [base, out] = process.argv.slice(2);
  const dirs = Object.fromEntries(Object.keys(KEEP).map((name) => [name, join(out, "conditions", name)]));
  const report = { base: git(ROOT, "rev-parse", base).trim(), conditions: {}, differences: {} };
  for (const [name, dir] of Object.entries(dirs)) {
    buildCondition(name, base, dir);
    const text = git(dir, "ls-files").trim().split("\n").filter(isText);
    report.conditions[name] = { files: text.length, bytes: text.reduce((n, f) => n + readFileSync(join(dir, f)).length, 0) };
  }
  for (const [a, b] of [["A", "B"], ["B", "C"], ["A", "C"]]) report.differences[a + b] = compare(dirs[a], dirs[b]);
  writeFileSync(join(out, "conditions.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
}
