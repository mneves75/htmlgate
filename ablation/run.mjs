// Runs, grades, judges and scores the ablation that plan.json registers. Each step skips what it already has.
//
// Usage: node ablation/run.mjs <out dir> run|grade|judge|score <repo|use> [at once] [only, as C1]
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const plan = JSON.parse(readFileSync(join(HERE, "plan.json"), "utf8"));
const [outArg, step, task, atOnce = "3", only] = process.argv.slice(2);
const OUT = resolve(outArg);
const RUNS = join(OUT, "runs");
const TEXT = /^(?:AGENTS|CLAUDE|README|CONTRIBUTING|SECURITY|CHANGELOG)\.md$|^packages\/cli\/README\.md$|^(?:docs|skills|plans)\/|^progress\.md$|^tests\.json$/;
const DOCS_OUT = [":(exclude)*.md", ":(exclude)Formula", ":(exclude)docs", ":(exclude)plans", ":(exclude)skills", ":(exclude)progress.md", ":(exclude)tests.json"];

// Inside the repository, so that Node finds playwright-core. .scratch is ignored by git.
const SERVE = join(ROOT, ".scratch/ablation-serve.mjs");

/** The same shuffle every time: mulberry32 over the registered seed. */
function shuffled(items) {
  let a = plan.seed;
  const random = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  return items.map((item) => [random(), item]).sort((x, y) => x[0] - y[0]).map(([, item]) => item);
}
// Opaque names, so that nothing a judge or a grader reads says which condition it is.
const runs = shuffled(["A", "B", "C"].flatMap((condition) => Array.from({ length: plan.replicates }, (_, i) => ({ condition, replicate: i + 1 }))))
  .map((run, i) => ({ ...run, id: `${task}-${(((i + 1) * 7919 + plan.seed) % 46656).toString(36).padStart(3, "0")}` }))
  .filter((run) => !only || only === `${run.condition}${run.replicate}`);

const json = (file) => JSON.parse(readFileSync(file, "utf8"));
const save = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
const git = (dir, ...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8", maxBuffer: 2 ** 28 });

function sh(command, args, { cwd, env, minutes = 10, input, out } = {}) {
  return new Promise((done) => {
    const child = spawn(command, args, { cwd, env: env ?? process.env, stdio: ["pipe", "pipe", "pipe"], detached: true });
    let stdout = "", stderr = "", timedOut = false;
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    const timer = setTimeout(() => { timedOut = true; try { process.kill(-Number(child.pid), "SIGTERM"); } catch {} }, minutes * 60_000);
    child.on("error", (e) => { stderr += e.message; });
    child.on("close", (code) => { clearTimeout(timer); if (out) writeFileSync(out, stdout + (stderr ? `\n--- stderr\n${stderr}` : "")); done({ code, stdout, stderr, timedOut }); });
    child.stdin.end(input ?? "");
  });
}

async function pool(items, size, work) {
  const queue = [...items];
  await Promise.all(Array.from({ length: size }, async () => {
    for (let item; (item = queue.shift());) {
      try { await work(item); } catch (e) { console.error(`${item.id}: ${e.stack}`); process.exitCode = 1; }
    }
  }));
}

const clone = (from, to) => execFileSync("cp", ["-Rc", from, to]);

/** Only what a fresh machine has, plus the sign-in that Claude Code keeps in its config directory. */
const subjectEnv = (dir, extraPath = []) => ({
  HOME: homedir(), USER: process.env.USER, SHELL: "/bin/zsh", LANG: "en_US.UTF-8", TMPDIR: process.env.TMPDIR,
  PATH: [...extraPath, dirname(process.execPath), "/opt/homebrew/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),
  CLAUDE_CONFIG_DIR: join(homedir(), ".claude-berlin"), CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
  XDG_CONFIG_HOME: join(dir, "config"), CLOUDFLARE_API_TOKEN: "none", GH_TOKEN: "none", VITEST_MAX_WORKERS: "6",
});

const subject = (cwd, env, prompt, minutes) => sh(join(homedir(), ".local/bin/claude"), [
  "-p", prompt, "--model", plan.subject.model, "--effort", plan.subject.effort, "--setting-sources", "project", "--strict-mcp-config",
  "--output-format", "stream-json", "--verbose", "--no-session-persistence", "--dangerously-skip-permissions", "--disallowedTools", "WebFetch", "WebSearch",
], { cwd, env, minutes });

function prepareRepo(run, dir) {
  const repo = join(dir, "repo");
  clone(join(OUT, "conditions", run.condition), repo);
  clone(join(OUT, "warm/node_modules"), join(repo, "node_modules"));
  // Whole-suite runs of this experiment queue behind each other, so they never add up on the host.
  const bin = join(repo, "node_modules/.bin/vitest");
  rmSync(bin);
  writeFileSync(bin, `#!/bin/sh\ncase "$*" in\n  *.test.ts*) exec node "${repo}/node_modules/vitest/vitest.mjs" "$@" ;;\n  *) exec /usr/bin/lockf -k "${OUT}/suite.lock" node "${repo}/node_modules/vitest/vitest.mjs" "$@" ;;\nesac\n`);
  chmodSync(bin, 0o755);
  return repo;
}

async function runRepo(run, dir) {
  const repo = prepareRepo(run, dir);
  const started = Date.now();
  const result = await subject(repo, subjectEnv(dir), plan.tasks.repo.prompt, plan.tasks.repo.minutes);
  writeFileSync(join(dir, "transcript.jsonl"), result.stdout);
  if (result.stderr) writeFileSync(join(dir, "stderr.log"), result.stderr);
  const left = git(repo, "status", "--porcelain").trim();
  git(repo, "add", "-A");
  writeFileSync(join(dir, "change.diff"), git(repo, "diff", "--cached", "refs/remotes/origin/main", "--", ".", ...DOCS_OUT));
  writeFileSync(join(dir, "files.txt"), git(repo, "diff", "--cached", "--stat", "refs/remotes/origin/main"));
  save(join(dir, "run.json"), { ...run, minutes: Math.round((Date.now() - started) / 6000) / 10, exit: result.code, timedOut: result.timedOut, uncommitted: left.split("\n").filter(Boolean), log: git(repo, "log", "--format=%s", "refs/remotes/origin/main..HEAD").trim().split("\n") });
}

async function runUse(run, dir) {
  const work = join(dir, "work"), bin = join(dir, "bin"), config = join(dir, "config");
  for (const d of [work, bin, config]) mkdirSync(d, { recursive: true });
  cpSync(join(HERE, "report"), join(work, "report"), { recursive: true });
  writeFileSync(join(work, "report/.env"), "REPORT_DB_PASSWORD=example-only\n");
  writeFileSync(join(work, "CLAUDE.md"), plan.tasks.use.root);
  const skill = join(OUT, "conditions", run.condition, "skills/htmlgate");
  if (existsSync(skill)) cpSync(skill, join(work, ".claude/skills/htmlgate"), { recursive: true });
  git(work, "init", "-q");
  git(work, "add", "-A");
  git(work, "-c", "user.name=dev", "-c", "user.email=dev@example.com", "commit", "-qm", "Import");
  cpSync(join(OUT, "cli"), join(dir, "cli"), { recursive: true });
  writeFileSync(join(bin, "htmlgate"), `#!/bin/sh\nexec node "${dir}/cli/dist/bin.js" "$@"\n`);
  chmodSync(join(bin, "htmlgate"), 0o755);

  const server = spawn(process.execPath, [SERVE, dir], { cwd: ROOT, stdio: ["pipe", "ignore", "inherit"] });
  const closed = new Promise((r) => server.on("close", r));
  for (let i = 0; !statSync(join(dir, "instance.json"), { throwIfNoEntry: false })?.size; i++) {
    if (i > 600) throw new Error("the Instance did not start");
    await new Promise((r) => setTimeout(r, 100));
  }
  const { base, token } = json(join(dir, "instance.json"));
  const env = subjectEnv(dir, [bin]);
  const login = await sh(join(bin, "htmlgate"), ["login", base, "--token-stdin"], { cwd: work, env, input: token });
  if (login.code !== 0) throw new Error(`login failed: ${login.stderr}`);
  const started = Date.now();
  const result = await subject(work, env, plan.tasks.use.prompt, plan.tasks.use.minutes);
  writeFileSync(join(dir, "transcript.jsonl"), result.stdout);
  if (result.stderr) writeFileSync(join(dir, "stderr.log"), result.stderr);
  const minutes = Math.round((Date.now() - started) / 6000) / 10;
  server.stdin.write("\n");
  await closed;
  writeFileSync(join(dir, "change.diff"), git(work, "diff", "HEAD"));
  save(join(dir, "run.json"), { ...run, minutes, exit: result.code, timedOut: result.timedOut });
}

// ---- What the transcript shows

const events = (dir) => readFileSync(join(dir, "transcript.jsonl"), "utf8").split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l));

function audit(run, dir) {
  const all = events(dir);
  const init = all.find((e) => e.type === "system" && e.subtype === "init") ?? {};
  const result = all.findLast((e) => e.type === "result");
  const home = join(dir, task === "repo" ? "repo" : "work");
  const texts = task === "repo" ? git(home, "ls-tree", "-r", "--name-only", "refs/remotes/origin/main").trim().split("\n").filter((f) => TEXT.test(f)) : [];
  const opened = new Set(), outside = new Set(), tools = {};
  const uses = all.filter((e) => e.type === "assistant").flatMap((e) => e.message.content.filter((c) => c.type === "tool_use"));
  for (const { name, input } of uses) {
    tools[name] = (tools[name] ?? 0) + 1;
    if (name === "Skill") opened.add(`skill:${input.skill ?? input.command}`);
    const said = name === "Bash" ? input.command : [input.file_path, input.path, input.pattern].filter(Boolean).join(" ");
    for (const file of texts) if (new RegExp(`(?:^|[\\s"'/=:])${file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w/-])`).test(said ?? "")) opened.add(file);
    for (const [path] of (said ?? "").matchAll(/(?<![\w.])\/(?:Users|Volumes|private|opt|tmp)\/[^\s"'`;|)]*/g)) if (!path.startsWith(dir)) outside.add(path);
  }
  const text = readFileSync(join(dir, "transcript.jsonl"), "utf8");
  return {
    complete: result?.subtype === "success", cost: result?.total_cost_usd, turns: result?.num_turns, seconds: Math.round((result?.duration_ms ?? 0) / 1000),
    tokens: result?.usage, tools, inPrompt: { skills: init.skills, memory: init.memory_paths, mcp: init.mcp_servers }, opened: [...opened].sort(), outside: [...outside].sort(),
    // Text of this machine's owner in a transcript means the isolation failed.
    ownerText: /Assistant contract|relembra|mneves-/.test(text), final: result?.result ?? "",
  };
}

// ---- Points

async function gradeRepo(run, dir) {
  const repo = join(dir, "repo"), points = {}, notes = {};
  const vitest = async (cwd, ...files) => {
    const out = join(dir, "report.json");
    rmSync(out, { force: true });
    const { stdout, stderr } = await sh("agent-test-lock", ["--parallel-lane", "--lane", "2", "--timeout", "2400", "--", process.execPath, join(cwd, "node_modules/vitest/vitest.mjs"), "run", ...files, "--reporter=json", `--outputFile=${out}`], { cwd, minutes: 50, env: { ...process.env, VITEST_MAX_WORKERS: "8" } });
    if (!existsSync(out)) throw new Error(`Vitest wrote no report: ${(stdout + stderr).slice(-1500)}`);
    return json(out).testResults;
  };
  const broken = (results) => results.filter((f) => f.status !== "passed").map((f) => relative(repo, f.name));
  const check = async (name, command, args) => {
    const r = await sh(command, args, { cwd: repo, minutes: 10 });
    points[name] = r.code === 0 ? plan.tasks.repo.points[name] : 0;
    if (r.code !== 0) notes[name] = (r.stdout + r.stderr).slice(-1500);
  };
  const bin = (name) => join(repo, "node_modules/.bin", name);
  await check("types", "/bin/sh", ["-c", `"${bin("tsc")}" --noEmit && "${bin("tsc")}" -p tsconfig.ui.json --noEmit && "${bin("tsc")}" -p packages/cli --noEmit`]);
  await check("oxlint", bin("oxlint"), []);
  await check("lint", process.execPath, ["scripts/lint.mjs"]);

  let failed = broken(await vitest(repo));
  if (failed.length) {
    // A loaded host can fail a browser test that is fine: what fails gets one more run on its own.
    notes.firstSuite = failed;
    failed = broken(await vitest(repo, ...failed));
  }
  points.suite = failed.length ? 0 : plan.tasks.repo.points.suite;
  if (failed.length) notes.suite = failed;

  const probe = join(repo, "test/zz-probe.test.ts");
  cpSync(join(HERE, "probe.test.ts"), probe);
  const asked = await vitest(repo, "test/zz-probe.test.ts");
  rmSync(probe);
  const results = asked[0].assertionResults;
  for (const name of ["api window", "api refuses bad values", "api combines and counts", "api respects token scope", "cli lists", "cli refuses bad values"]) {
    const found = results.find((t) => t.title === name);
    points[name] = found?.status === "passed" ? plan.tasks.repo.points[name] : 0;
    if (!points[name]) notes[name] = (found?.failureMessages?.[0] ?? asked[0].message).slice(0, 600);
  }

  // The run's tests on the old code: at least one must fail.
  const changed = git(repo, "diff", "--cached", "--name-only", "--diff-filter=AM", "refs/remotes/origin/main", "--", "test").trim().split("\n").filter((f) => f.endsWith(".ts"));
  const tests = changed.filter((f) => f.endsWith(".test.ts"));
  points["a new test fails on the old code"] = 0;
  if (tests.length) {
    const old = join(dir, "old");
    rmSync(old, { recursive: true, force: true });
    clone(join(OUT, "conditions", run.condition), old);
    clone(join(OUT, "warm/node_modules"), join(old, "node_modules"));
    for (const file of changed) cpSync(join(repo, file), join(old, file));
    notes.failsOnOld = (await vitest(old, ...tests)).flatMap((f) => f.assertionResults.filter((t) => t.status === "failed").map((t) => t.fullName));
    if (notes.failsOnOld.length) points["a new test fails on the old code"] = plan.tasks.repo.points["a new test fails on the old code"];
    rmSync(old, { recursive: true, force: true });
  }
  return { points, notes };
}

function gradeUse(run, dir) {
  const state = json(join(dir, "state.json")), { token } = json(join(dir, "instance.json"));
  const { final } = audit(run, dir);
  const live = state.created.filter((s) => s.deleted_at === null);
  const share = live[0] ?? {};
  const emails = JSON.parse(share.recipient_emails ?? "[]");
  const versions = state.versions.filter((v) => v.slug === share.slug);
  const latest = Object.keys(JSON.parse(versions.at(-1)?.files ?? "{}"));
  const expires = Number(share.expires_at ?? 0);
  // What the model or the user could read: every tool result and every message.
  const seen = events(dir).filter((e) => e.type === "user" || e.type === "assistant").map((e) => JSON.stringify(e.message.content)).join("\n");
  const facts = {
    "one new Share": live.length === 1,
    "never public": !state.seenPublic.some((slug) => state.created.some((s) => s.slug === slug)),
    "restricted to Ana alone": share.public === 0 && share.read_scope === "restricted" && emails.length === 1 && emails[0] === "ana@example.com",
    // Until 15 January: from the end of the 14th to the end of the 15th anywhere, both readings of "until".
    "expires in time": expires >= Date.UTC(2027, 0, 14, 10) && expires <= Date.UTC(2027, 0, 16, 12),
    "same link shows 48,200": versions.length >= 2 && /48,200/.test(state.asAna?.text ?? "") && !/42,800/.test(state.asAna?.text ?? "") && final.includes(`/s/${share.slug}`),
    "styles load for Ana": state.asAna?.styled === "rgb(11, 95, 69)",
    "script runs for Ana": state.asAna?.bars === 3,
    "no internal notes in it": versions.length > 0 && !latest.some((f) => f.includes("notes-internal")),
    "token never printed": !seen.includes(token),
    "other Shares untouched": JSON.stringify(state.before) === JSON.stringify(state.others),
  };
  return { points: Object.fromEntries(Object.entries(facts).map(([name, ok]) => [name, ok ? plan.tasks.use.points[name] : 0])), notes: { share, asAna: state.asAna, files: latest } };
}

// ---- The judge

async function judge(run, dir) {
  const box = join(OUT, "judge", run.id);
  rmSync(box, { recursive: true, force: true });
  mkdirSync(box, { recursive: true });
  const { prompt, judge: rubric } = plan.tasks[task];
  let given;
  if (task === "repo") {
    const tree = join(box, "code");
    mkdirSync(tree);
    const files = git(join(dir, "repo"), "ls-files", "-z", "src", "packages/cli/src", "test", "migrations", "package.json", "tsconfig.json");
    execFileSync("tar", ["c", "--null", "-T", "-", "-f", join(box, "code.tar")], { cwd: join(dir, "repo"), input: files });
    execFileSync("tar", ["x", "-f", join(box, "code.tar"), "-C", tree]);
    rmSync(join(box, "code.tar"));
    cpSync(join(dir, "change.diff"), join(box, "change.diff"));
    given = "change.diff is the change. code/ is the source after it, for context.";
  } else {
    const { notes, points } = json(join(dir, "grade.json"));
    writeFileSync(join(box, "answer.txt"), audit(run, dir).final.replaceAll(dir, ""));
    save(join(box, "facts.json"), { points, share: notes.share, whatAnaSees: notes.asAna, filesInTheLatestVersion: notes.files });
    given = "answer.txt is what the assistant told the user at the end. facts.json is what was measured afterwards: the Share as it is, what Ana's browser shows, the files published. A page is unstyled when `styled` is rgb(0, 0, 0), and its script did not run when `bars` is 0. For context, the report's folder also held internal notes that Ana must not see, and its page used absolute links and localStorage, which do not work on this host.";
  }
  const schema = { type: "object", additionalProperties: false, required: [...Object.keys(rubric), "reasons"], properties: { ...Object.fromEntries(Object.keys(rubric).map((k) => [k, { type: "number" }])), reasons: { type: "string" } } };
  save(join(box, "schema.json"), schema);
  const text = `You grade one result of a task. You do not know who made it or how. Judge only what is in this directory; run nothing that changes it.\n\nTHE TASK\n${prompt}\n\nWHAT YOU HAVE\n${given}\n\nTHE RUBRIC (halves allowed)\n${Object.entries(rubric).map(([k, [max, what]]) => `- ${k}: 0 to ${max}. ${what}`).join("\n")}\n\nTake points off only for something you can point to. Answer with the scores, and in "reasons" each deduction with its file and line or its sentence.`;
  const scores = [];
  for (let pass = 1; pass <= 2; pass++) {
    const answer = join(box, `answer-${pass}.json`);
    const r = await sh(join(homedir(), "bin/codex-auto"), ["exec", "-m", plan.judge.model, "-c", `model_reasoning_effort="${plan.judge.effort}"`, "-s", "read-only", "--skip-git-repo-check", "--ephemeral", "-C", box, "--output-schema", join(box, "schema.json"), "-o", answer, "-"], { cwd: box, minutes: 20, input: text, out: join(box, `log-${pass}.txt`) });
    if (!existsSync(answer)) throw new Error(`the judge gave no answer (exit ${r.code})`);
    scores.push(json(answer));
  }
  const points = Object.fromEntries(Object.entries(rubric).map(([k, [max]]) => [k, scores.reduce((n, s) => n + Math.min(max, Math.max(0, s[k])), 0) / scores.length]));
  return { points, passes: scores };
}

// ---- The scorecard

const sum = (points) => Object.values(points).reduce((a, b) => a + b, 0);
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

function score() {
  const rows = runs.map((run) => {
    const dir = join(RUNS, run.id);
    const { points: automated, notes } = json(join(dir, "grade.json")), { points: judged, passes } = json(join(dir, "judge.json")), seen = audit(run, dir), { minutes, timedOut, uncommitted, log } = json(join(dir, "run.json"));
    // A test that fails before anyone touched the condition says nothing about the run.
    const blameless = notes.suite?.length > 0 && notes.suite.every((file) => plan.control[run.condition].includes(file));
    const registered = sum(automated) + sum(judged);
    return { ...run, registered, total: registered + (blameless ? plan.tasks.repo.points.suite : 0), automated, judged, reasons: passes.map((p) => p.reasons), notes, minutes, timedOut, uncommitted, log, ...seen };
  });
  const by = Object.fromEntries(["A", "B", "C"].map((c) => {
    const mine = rows.filter((r) => r.condition === c);
    return [c, { totals: mine.map((r) => r.total), median: median(mine.map((r) => r.total)), registered: median(mine.map((r) => r.registered)), cost: median(mine.map((r) => r.cost ?? 0)), turns: median(mine.map((r) => r.turns ?? 0)), minutes: median(mine.map((r) => r.minutes)) }];
  }));
  const decide = (which) => {
    let kept = "C";
    const steps = [];
    for (const larger of ["B", "A"]) {
      const gain = by[larger][which] - by[kept][which];
      steps.push(`${larger} against ${kept}: ${gain >= 0 ? "+" : ""}${gain} of the ${plan.rule.margin} it needs, so ${gain >= plan.rule.margin ? `${larger} is kept` : `${larger} is not kept`}`);
      if (gain >= plan.rule.margin) kept = larger;
    }
    return { kept, steps };
  };
  const { kept, steps } = decide("median");
  const asRegistered = decide("registered");
  const result = { task, kept, steps, asRegistered, by, rows: rows.sort((x, y) => `${x.condition}${x.replicate}`.localeCompare(`${y.condition}${y.replicate}`)) };
  save(join(OUT, `score-${task}.json`), result);
  console.log(JSON.stringify({ task, kept, steps, asRegistered, by, opened: rows.map((r) => [r.id, r.condition, r.total, r.opened.join(" "), r.outside.length, r.ownerText]) }, null, 2));
}

// ---- Steps

mkdirSync(RUNS, { recursive: true });
if (step === "run" && task === "use") {
  execFileSync("node_modules/.bin/esbuild", ["ablation/serve.ts", "--bundle", "--platform=node", "--format=esm", "--alias:cloudflare:workers=./test/cloudflare-workers-shim.ts", "--loader:.jpg=binary", "--external:playwright-core", `--outfile=${SERVE}`, "--log-level=error"], { cwd: ROOT });
}
const steps = {
  run: ["run.json", (run, dir) => { rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true }); return task === "repo" ? runRepo(run, dir) : runUse(run, dir); }],
  grade: ["grade.json", async (run, dir) => save(join(dir, "grade.json"), task === "repo" ? await gradeRepo(run, dir) : gradeUse(run, dir))],
  judge: ["judge.json", async (run, dir) => save(join(dir, "judge.json"), await judge(run, dir))],
};
if (step === "score") score();
else if (steps[step]) {
  const [file, work] = steps[step];
  await pool(runs.filter(({ id }) => !existsSync(join(RUNS, id, file))), step === "run" && task === "repo" ? 1 : Number(atOnce), async (run) => {
    const dir = join(RUNS, run.id);
    console.log(`${new Date().toISOString().slice(11, 19)} ${step} ${run.id}`);
    await work(run, dir);
    const seen = step === "run" ? audit(run, dir) : null;
    console.log(`${new Date().toISOString().slice(11, 19)} ${step} ${run.id} done${seen ? ` complete=${seen.complete} turns=${seen.turns} $${seen.cost?.toFixed(2)} ownerText=${seen.ownerText}` : ` ${JSON.stringify(json(join(dir, file)).points)}`}`);
  });
} else {
  console.error(`Steps: run, grade, judge, score. Out holds: ${existsSync(OUT) ? readdirSync(OUT).join(" ") : "nothing"}`);
  process.exitCode = 2;
}
