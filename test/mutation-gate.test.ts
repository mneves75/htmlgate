// The mutation gate must never certify a violation it did not see fail: the real scripts/mutate.mjs over a fixture
// repository with a stand-in Vitest, and the real reporter and classifier over the installed one.
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
// @ts-expect-error plain JavaScript module
import { classifyMutation } from "../scripts/mutation-reporter.mjs";

const ROOT = process.cwd();
const SANDBOX = "shares lose the sandbox header";
const CLI_MUTATION = "the CLI prints tokens";
let fixture: string;

/** `sh` stands in for `vitest run <file>`: it writes the report and teardown marker FAKE_OUTCOME calls for. */
const FAKE_VITEST = String.raw`#!/bin/sh
echo $$ >> "$FAKE_LOG.pids"
planted=$(diff -rq src "$FIXTURE/src" >/dev/null && echo pristine || echo planted)
printf '%s %s %s\n' "$2" "$planted" "$(pwd -P)" >> "$FAKE_LOG"
[ "$planted$CI" = pristine ] && exit $FAKE_CONTROL
[ -n "$FAKE_SECONDS" ] && sleep "$FAKE_SECONDS"
: > "$TMPDIR/left by the run"
state=failed; status=1; unhandled='[]'; errors='[{"name":"AssertionError","message":"expected sandbox"}]'
case "$FAKE_OUTCOME" in
  green) state=passed; status=0; errors='[]' ;;
  timeout) errors='[{"name":"Error","message":"Test timed out in 30000ms"}]' ;;
  unhandled) unhandled='[{"name":"Error","message":"unhandled"}]' ;;
  signal) kill -KILL $$ ;;
esac
case "$FAKE_OUTCOME" in
  missing) ;;
  malformed) printf 'bad JSON' > "$HTMLGATE_MUTATION_REPORT" ;;
  *) printf '{"reason":"%s","errors":%s,"modules":[{"name":"%s","state":"%s","errors":[],"suites":[],"tests":[{"name":"the Share sandbox","state":"%s","errors":%s}]}]}' \
       "$state" "$unhandled" "$2" "$state" "$state" "$errors" > "$HTMLGATE_MUTATION_REPORT" ;;
esac
[ "$FAKE_OUTCOME" = teardown ] || printf complete > "$HTMLGATE_MUTATION_TEARDOWN"
[ "$FAKE_OUTCOME" = late-close ] && echo "error during close" >&2
exit $status
`;
const FAKE_TSC = `#!/bin/sh
printf 'tsc %s\\n' "$*" >> "$FAKE_LOG"
exit \${FAKE_TSC:-0}
`;

beforeAll(() => {
  fixture = mkdtempSync(join(tmpdir(), "htmlgate-gate-"));
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe", maxBuffer: 32 * 1024 * 1024 });
  for (const file of git(ROOT, "ls-files", "-z", "--cached", "--others", "--exclude-standard").split("\0").filter(Boolean)) {
    if (!existsSync(join(ROOT, file))) continue;
    mkdirSync(join(fixture, dirname(file)), { recursive: true });
    copyFileSync(join(ROOT, file), join(fixture, file));
  }
  git(fixture, "init", "-q");
  mkdirSync(join(fixture, "node_modules/.bin"), { recursive: true });
  for (const [name, script] of [["vitest", FAKE_VITEST], ["tsc", FAKE_TSC]] as const) {
    writeFileSync(join(fixture, "node_modules/.bin", name), script);
    chmodSync(join(fixture, "node_modules/.bin", name), 0o755);
  }
});
afterAll(() => rmSync(fixture, { recursive: true, force: true }));

/** Starts the gate in the fixture; `log` lists what the stand-ins were run with. */
function start(args: string[], env: Record<string, string> = {}) {
  const logFile = join(mkdtempSync(join(tmpdir(), "htmlgate-gate-log-")), "runs");
  const child = spawn(process.execPath, ["scripts/mutate.mjs", ...args], {
    cwd: fixture, env: { ...process.env, CI: "1", ...env, TMPDIR: dirname(logFile), FAKE_LOG: logFile, FIXTURE: fixture }, stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  const lines = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean) : []);
  const log = () => lines(logFile);
  const done = new Promise<{ exit: number | null; out: string; log: string[]; pids: number[]; temporary: string[] }>((resolve) => {
    child.on("close", (exit) => {
      resolve({ exit, out, log: log(), pids: lines(`${logFile}.pids`).map(Number), temporary: readdirSync(dirname(logFile)) });
      rmSync(dirname(logFile), { recursive: true, force: true });
    });
  });
  return { child, log, done };
}
const gate = (args: string[], env?: Record<string, string>) => start(args, env).done;
const names = (out: string) => [...out.matchAll(/^CAUGHT\s+(.+?) \(test\/[^)]+\):/gm)].map((m) => m[1]!);
const pristine = () => spawnSync("diff", ["-rq", join(fixture, "src"), join(ROOT, "src")]).status === 0;
const left = () => existsSync(join(fixture, ".scratch/mutate"));
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function running(run: ReturnType<typeof start>) {
  const deadline = Date.now() + 30_000;
  while (run.log().length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
}
const LONG = ["--only", "a mutation accepts", "--jobs", "1"];

describe("the gate", () => {
  test("an assertion is CAUGHT with its test name; the violation is planted in a copy, which is removed", async () => {
    const r = await gate(["--only", SANDBOX]);
    expect(r.exit, r.out).toBe(0);
    expect(names(r.out)).toEqual([SANDBOX]);
    expect(r.out).toContain("the Share sandbox");
    expect(r.log).toHaveLength(1);
    expect(r.log[0]).toMatch(/^test\/viewer\.test\.ts planted .*\/\.scratch\/mutate\/\d+-1$/);
    expect(pristine()).toBe(true);
    expect(left()).toBe(false);
    // A run is stopped at its first failure, before its own clean-up.
    expect(r.temporary.sort()).toEqual(["runs", "runs.pids"]);
  });

  test("a run by hand starts with the tests as they are, and certifies nothing when they fail already", async () => {
    const kinds = (log: string[]) => log.map((line) => line.split(" ")[1]);
    const failing = await gate(["--only", SANDBOX], { CI: "", FAKE_CONTROL: "1" });
    expect([failing.exit, names(failing.out), kinds(failing.log)]).toEqual([1, [], ["pristine"]]);
    expect(failing.out).toContain("fail before anything is planted");
    const passing = await gate(["--only", SANDBOX], { CI: "" });
    expect([passing.exit, names(passing.out), kinds(passing.log)]).toEqual([0, [SANDBOX], ["pristine", "planted"]]);
    const shard = await gate(["--shard", "1/4294967296"], { CI: "", FAKE_CONTROL: "1" });
    expect([shard.exit, shard.log.length, shard.out]).toEqual([1, 1, expect.stringContaining("fail before anything is planted")]);
  });

  test("a green run is MISSED and fails the gate", async () => {
    const r = await gate(["--only", SANDBOX], { FAKE_OUTCOME: "green" });
    expect(r.exit).toBe(1);
    expect(r.out).toContain(`MISSED  ${SANDBOX}`);
  });

  test.each(["timeout", "missing", "malformed", "unhandled", "signal", "teardown", "late-close"])("a %s runner failure is BROKEN, never caught", async (outcome) => {
    const r = await gate(["--only", SANDBOX], { FAKE_OUTCOME: outcome });
    expect(r.exit).toBe(1);
    expect(r.out).toContain(`BROKEN  ${SANDBOX}`);
    expect(r.out).not.toContain("CAUGHT");
  });

  test("a BROKEN mutation is reported and the others still run", async () => {
    const r = await gate(["--only", "a mutation accepts"], { FAKE_OUTCOME: "timeout" });
    expect(r.exit).toBe(1);
    expect(r.log.length).toBeGreaterThan(1);
    expect(r.out).toContain(`${r.log.length} of ${r.log.length} not caught`);
  });

  test("a mutated CLI has only to type-check, unused locals aside, or it is BROKEN", async () => {
    const ok = await gate(["--only", CLI_MUTATION]);
    expect(ok.exit, ok.out).toBe(0);
    expect(ok.log[0]).toBe("tsc -p packages/cli --noUnusedLocals false");
    const bad = await gate(["--only", CLI_MUTATION], { FAKE_TSC: "2" });
    expect(bad.exit).toBe(1);
    expect(bad.out).toMatch(/BROKEN .*does not type-check/);
    expect(bad.log).toHaveLength(1);
  });

  test.each(["SIGINT", "SIGTERM", "SIGHUP"] as const)("%s stops the running test, plants nothing more, removes the copies and exits 130", async (signal) => {
    const run = start(LONG, { FAKE_SECONDS: "30" });
    await running(run);
    run.child.kill(signal);
    const r = await run.done;
    expect(r.exit, r.out).toBe(130);
    expect(r.log).toHaveLength(1);
    expect(r.out).toContain("Interrupted");
    expect(r.out).not.toContain("CAUGHT");
    await expect.poll(() => r.pids.filter(alive)).toEqual([]);
    expect(pristine()).toBe(true);
    expect(left()).toBe(false);
  });

  test("a closed stdout stops the gate: nothing keeps running and the copies are removed", async () => {
    const run = start(LONG, { FAKE_SECONDS: "1" });
    await running(run);
    run.child.stdout.destroy();
    const r = await run.done;
    expect(r.exit, r.out).toBe(130);
    expect(r.log.length).toBeLessThan(3);
    await expect.poll(() => r.pids.filter(alive)).toEqual([]);
    expect(left()).toBe(false);
  });

  test("an uncaught exception takes the running test and the copies with it", async () => {
    const boom = `data:text/javascript,${encodeURIComponent("import{existsSync}from'node:fs';const t=setInterval(()=>{if(existsSync(process.env.FAKE_LOG)){clearInterval(t);throw new Error('boom')}},20);t.unref()")}`;
    const r = await gate(LONG, { FAKE_SECONDS: "30", NODE_OPTIONS: `--import=${boom}` });
    expect(r.exit, r.out).toBe(1);
    expect(r.out).toContain("boom");
    expect(r.pids.length).toBeGreaterThan(0);
    await expect.poll(() => r.pids.filter(alive)).toEqual([]);
    expect(left()).toBe(false);
  });

  test("the next start removes the copies of a gate that was killed, and no live gate's", async () => {
    const dead = join(fixture, ".scratch/mutate/999999999-1");
    const live = join(fixture, `.scratch/mutate/${process.pid}-1`);
    for (const copy of [dead, live]) mkdirSync(copy, { recursive: true });
    expect((await gate(["--only", SANDBOX])).exit).toBe(0);
    expect(existsSync(dead)).toBe(false);
    expect(existsSync(live)).toBe(true);
    rmSync(join(fixture, ".scratch/mutate"), { recursive: true, force: true });
  });

  test.each([
    ["--help"], ["--onyl", "x"], ["x"], ["--shard"], ["--shard", "-1/6"], ["--check=yes"], ["--shard=1/6", "--shard=2/6"], ["--check", "--only", SANDBOX, "--only", "setup"],
  ])("an argument it does not know, or one given twice (%j), exits 2 with the usage line and runs nothing", async (...argv) => {
    const r = await gate(argv);
    expect(r.exit, r.out).toBe(2);
    expect(r.out).toContain("Usage: node scripts/mutate.mjs");
    expect(r.log).toEqual([]);
    expect(left()).toBe(false);
  });

  test("--check verifies anchors without copying or running anything", async () => {
    const r = await gate(["--only", SANDBOX, "--check"]);
    expect(r.exit).toBe(0);
    expect(r.out).toContain("Verified 1 unique mutation anchors without changing source.");
    expect(r.log).toEqual([]);
    expect(left()).toBe(false);
  });

  test("shards partition the selected mutations: disjoint, none empty, none lost", async () => {
    const full = await gate(["--only", "setup", "--jobs", "2"]);
    expect(full.exit, full.out).toBe(0);
    expect(names(full.out).length).toBeGreaterThan(8);
    const seen: string[] = [];
    for (let i = 1; i <= 4; i++) {
      const r = await gate(["--only", "setup", "--shard", `${i}/4`, "--jobs", "2"]);
      expect(r.exit, `shard ${i}/4: ${r.out}`).toBe(0);
      expect(r.out).toContain(`Shard ${i}/4:`);
      expect(names(r.out).length).toBeGreaterThan(0);
      seen.push(...names(r.out));
    }
    expect(seen.sort()).toEqual(names(full.out).sort());
  }, 240_000);

  test.each([
    [["--shard", "0/6"]], [["--shard", "7/6"]], [["--shard", "1/0"]], [["--shard", "1.5/6"]],
    [["--shard", "abc/6"]], [["--shard", "1/6/2"]], [["--jobs", "0"]],
  ])("an invalid %j fails closed with exit 1", async (argv) => {
    const r = await gate(argv);
    expect(r.exit).toBe(1);
    expect(r.out).toContain(argv[0]!.split("=")[0]!);
    expect(r.log).toEqual([]);
  });

  test.each([
    [["--shard=999/999", "--check"]], [["--shard=999/999"]], [["--only", "a token can mint tokens", "--shard=2/2", "--check"]], [["--shard=4294967296/4294967296", "--check"]],
  ])("the empty shard %j fails closed with exit 1", async (argv) => {
    const r = await gate(argv);
    expect(r.exit).toBe(1);
    expect(r.out).toContain("matched 0 mutations");
    expect(r.log).toEqual([]);
  });

  test("a shard count beyond the number of mutations gives shard 1 one anchor", async () => {
    const r = await gate(["--shard=1/4294967296", "--check"]);
    expect(r.exit).toBe(0);
    expect(r.out).toContain("Verified 1 unique mutation anchors without changing source.");
  });
});

test("a record that is none is BROKEN, though another test failed as it should", () => {
  const control = { name: "control", state: "failed", errors: [{ name: "AssertionError", message: "expected" }] };
  const verdict = (suites: unknown[]) => classifyMutation({ reason: "failed", errors: [], modules: [{ name: "a.test.ts", state: "failed", errors: [], suites, tests: [control] }] }, 1, null, "a.test.ts").state;
  expect([[], [null], [{ name: "guard" }]].map(verdict)).toEqual(["CAUGHT", "BROKEN", "BROKEN"]);
});

// The installed Vitest, not mocked reporter objects: assertion, hook and runtime outcomes differ. The last column is
// what a BROKEN result must keep of the failing test, so the gate's log names the cause.
test.concurrent.each([
  ["assertion", "test('control', () => expect(1).toBe(2))", "CAUGHT", null],
  ["green", "test('control', () => expect(1).toBe(1))", "MISSED", null],
  ["stopped", "test.concurrent('control', async () => expect(1).toBe(2)); test.concurrent('in flight', ({ signal }) => new Promise(() => signal.addEventListener('abort', () => void Promise.reject(new Error('closed'))))); describe('later', () => test('not reached', () => { throw new TypeError() }))", "CAUGHT", null],
  ["skipped", "test.skip('control', () => expect(1).toBe(2))", "BROKEN", null],
  ["mixed-skipped", "test.skip('missing control', () => expect(1).toBe(2)); test('assertion control', () => expect(1).toBe(2))", "BROKEN", null],
  ["pending", "test.todo('missing control'); test('assertion control', () => expect(1).toBe(2))", "BROKEN", null],
  ["timeout", "test('control', () => new Promise(() => {}), 20)", "BROKEN", /Test timed out in 20ms/],
  ["runtime", "test('control', () => { const d = undefined as unknown as { slug: number }; expect(d.slug).toBe(1) })", "BROKEN", /TypeError/],
  ["hook", "beforeAll(() => { throw new Error('hook failed') }); test('control', () => expect(1).toBe(1))", "BROKEN", /hook failed/],
  ["unhandled", "test('control', () => { Promise.reject(new Error('unhandled')); expect(1).toBe(1) })", "BROKEN", null],
  ["hook, then an assertion", "describe('guard', () => { afterAll(() => { throw new Error('hook failed') }); test('done', () => {}) }); test('control', () => expect(1).toBe(2))", "BROKEN", null],
  ["unhandled, then an assertion", "test('guard', async () => { void Promise.reject(new Error('unhandled')); await new Promise((r) => setTimeout(r, 50)) }); test('control', () => expect(1).toBe(2))", "BROKEN", null],
  ["skipped by the test itself", "test('guard', ({ skip }) => skip()); test('control', () => expect(1).toBe(2))", "BROKEN", null],
  ["close-signal", "test('control', () => expect(1).toBe(2))", "BROKEN", null],
  ["close-interrupt", "test('control', () => expect(1).toBe(2))", "BROKEN", null],
  ["close-error", "test('control', () => expect(1).toBe(2))", "BROKEN", null],
] as const)("the real reporter classifies %s", async (name, body, expected, keeps) => {
  mkdirSync(join(ROOT, ".scratch"), { recursive: true });
  const dir = mkdtempSync(join(ROOT, ".scratch/reporter-control-"));
  const file = relative(ROOT, join(dir, "fixture.test.ts"));
  const reportFile = join(dir, "result.json");
  const config = join(dir, "vitest.config.mjs");
  try {
    writeFileSync(join(ROOT, file), `import { afterAll, beforeAll, describe, expect, test } from 'vitest';\n${body};\n`);
    const setup = join(dir, "setup.mjs");
    const closing = name.startsWith("close-");
    const signal = name === "close-interrupt" ? "SIGINT" : "SIGTERM";
    if (closing) writeFileSync(setup, name === "close-error"
      ? "export default () => () => { throw new Error('late close failure') };"
      : `export default () => () => { process.kill(process.pid, '${signal}') };`);
    writeFileSync(config, `export default { test: { include: [${JSON.stringify(file)}], reporters: ['./scripts/mutation-reporter.mjs'], teardownTimeout: 1000, ${closing ? `globalSetup: [${JSON.stringify(setup)}]` : ""} } };\n`);
    const result = await new Promise<{ status: number | null; signal: string | null; stderr: string }>((resolve) => {
      execFile(process.execPath, [join(ROOT, "node_modules/vitest/vitest.mjs"), "run", "--config", config], {
        env: { ...process.env, HTMLGATE_MUTATION_REPORT: reportFile },
      }, (error, _stdout, stderr) => {
        resolve({ status: error ? (typeof error.code === "number" ? error.code : null) : 0, signal: error && typeof error.signal === "string" ? error.signal : null, stderr });
      });
    });
    const verdict: unknown = classifyMutation(JSON.parse(readFileSync(reportFile, "utf8")), result.status, result.signal, file, result.stderr);
    expect(verdict).toMatchObject({ state: expected });
    if (keeps) expect(JSON.stringify(verdict)).toMatch(keeps);
    // The reason stays as it was: logs are searched for it.
    if (name === "timeout" || name === "runtime") expect(verdict).toMatchObject({ reason: "test timeout or runtime failure, not an assertion", failed: [{ name: "control" }] });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
