import { writeFileSync } from "node:fs";

// A property that fails throws an Error of fast-check's own; what failed in it is the cause.
const errors = (values = []) => values.map((e) => ({
  name: e.message.startsWith("Property failed after") ? e.cause?.name ?? e.name : e.name,
  message: e.message,
}));

export default class MutationReporter {
  /** Each failure as it was first told: the stop that follows can overwrite it. */
  failures = new Map();
  /** What was already wrong at the first of them. What comes later can be the stop's own doing: a page closes under a request. */
  unhandled = [];
  suites = new Map();
  skipped = new Set();

  onInit(vitest) {
    this.vitest = vitest;
    // Vitest 5 preserves exit code 1 if interrupted after a failed assertion.
    // The parent must distinguish interrupted teardown from a completed run.
    process.once("SIGINT", () => { process.exitCode = 130; });
    process.once("SIGTERM", () => { process.exitCode = 143; });
  }

  onTestSuiteResult(suite) {
    if (!this.failures.size) this.suites.set(suite.id, suite.errors());
  }

  /** One failure settles what a mutated run is asked, so the run ends there. */
  onTestCaseResult(test) {
    const result = test.result();
    if (result.state === "skipped" && !this.failures.size) this.skipped.add(test.id);
    if (result.state !== "failed") return;
    if (!this.failures.size) this.unhandled = this.vitest.state.getUnhandledErrors();
    this.failures.set(test.id, result);
    void this.vitest.cancelCurrentRun("test-failure");
  }

  onTestRunEnd(modules, unhandledErrors, reason) {
    const stopped = this.failures.size > 0;
    const report = {
      reason, errors: errors(stopped ? this.unhandled : unhandledErrors),
      modules: modules.map((m) => ({
        name: m.relativeModuleId, state: m.state(), errors: stopped ? [] : errors(m.errors()),
        suites: [...m.children.allSuites()].map((s) => ({ name: s.fullName, state: s.state(), errors: errors(stopped ? this.suites.get(s.id) : s.errors()) })),
        tests: [...m.children.allTests()].map((t) => {
          const result = this.failures.get(t.id) ?? t.result();
          // The stop leaves a test unfinished, which is not a test that was skipped.
          const state = result.state === "skipped" && t.options.mode === "run" && !this.skipped.has(t.id) ? "pending" : result.state;
          return { name: t.fullName, state, errors: errors(result.errors) };
        }),
      })),
    };
    writeFileSync(process.env.HTMLGATE_MUTATION_REPORT, JSON.stringify(report));
  }
}

const object = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const validErrors = (v) => Array.isArray(v) && v.every((e) => object(e) && typeof e.name === "string" && typeof e.message === "string");

export function classifyMutation(report, status, signal, testFile, stderr = "") {
  const broken = (reason, failed = []) => ({ state: "BROKEN", reason, failed });
  if (signal || (status !== 0 && status !== 1)) return broken(`runner exit ${status}, signal ${signal ?? "none"}`);
  if (stderr.trim()) return broken(`runner stderr must be diagnosed: ${stderr.trim().slice(0, 1000)}`);
  if (!object(report) || !["passed", "failed", "interrupted"].includes(report.reason) || !validErrors(report.errors) || report.errors.length || !Array.isArray(report.modules) || report.modules.length !== 1) return broken("missing or invalid report, or an unhandled error");
  // The first failure ended the run, with tests unfinished. A run that a signal ended has another status.
  const cut = report.reason === "interrupted";
  const ended = (x, ...unfinished) => object(x) && ["passed", "failed", ...(cut ? unfinished : [])].includes(x.state) && validErrors(x.errors);
  const m = report.modules[0];
  if (!ended(m, "pending", "skipped") || m.name !== testFile || m.errors.length || !Array.isArray(m.suites) || !Array.isArray(m.tests) || !m.tests.length) return broken(`missing test control or module/startup failure: ${m?.errors?.[0]?.message.slice(0, 2000) ?? "no error recorded"}`);
  const bad = m.suites.findIndex((s) => !ended(s, "pending", "skipped") || s.errors.length);
  if (bad >= 0) return broken(`suite/hook failure or an invalid control: ${m.suites[bad]?.errors?.[0]?.message ?? "no error recorded"}`);
  if (m.tests.some((t) => !ended(t, "pending") || typeof t.name !== "string")) return broken("invalid, skipped or pending test control");
  const failed = m.tests.filter((t) => t.state === "failed");
  if (failed.some((t) => !t.errors.length || t.errors.some((e) => e.name !== "AssertionError"))) return broken("test timeout or runtime failure, not an assertion", failed);
  if (m.tests.some((t) => t.state === "passed" && t.errors.length)) return broken("test required a retry");
  if (!failed.length && status === 0 && report.reason === "passed" && m.state === "passed") return { state: "MISSED", reason: "tests remained green", failed };
  if (failed.length && status === 1 && (cut || (report.reason === "failed" && m.state === "failed"))) return { state: "CAUGHT", reason: "assertion failures", failed };
  return broken("runner exit and test report disagree");
}
