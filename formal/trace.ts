// Checks a TLA+ model with tla-ts, then drives the real code over the model's whole state graph.
// Every action is tried in every state the model reaches, and after each one:
// - where the model enables that action, one of its successors must show what the code shows;
// - where it does not, the model refuses the step, so the code must show no change.
// So a missing guard, a missing effect and an extra effect each fail. (tla 0.0.24 has no `--trace` of its own.)
import { fail } from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { check, formatValue } from "tla";

type Scalar = string | number | boolean;
/** What the code shows: model variables by name. A tuple stands for a function over 1..n. */
export type Seen = Record<string, Scalar | Scalar[]>;

/**
 * The real code under one model: an operation for every action, and what it shows. An operation returns false
 * when it ran no code (no call is pending, say), which only an action the model refuses may do.
 */
export interface World {
  act: Record<string, () => unknown>;
  see: () => Seen | Promise<Seen>;
}

interface Node {
  vars: Record<string, string>;
  next: Map<string, Node[]>;
}

const tlaValue = (v: Scalar | Scalar[]): string =>
  Array.isArray(v) ? `<<${v.map(tlaValue).join(", ")}>>` : typeof v === "boolean" ? String(v).toUpperCase() : typeof v === "string" ? JSON.stringify(v) : String(v);
const format = (record: Record<string, unknown>) => Object.fromEntries(Object.entries(record).map(([k, v]) => [k, formatValue(v as never)]));
const show = (vars: Record<string, string>) => Object.entries(vars).map(([k, v]) => `${k}=${v}`).join(" ");

/**
 * Model-checks `formal/<name>.tla` for the invariants its `\* invariants:` line names. An `Alias` record adds
 * derived values the code can show beside the variables.
 */
export async function explore(name: string) {
  const source = readFileSync(join(import.meta.dirname, `${name}.tla`), "utf8");
  const invariants = /^\\\* invariants: (.+)$/m.exec(source)?.[1]?.trim().split(/\s+/);
  if (!invariants) throw new Error(`${name}.tla names no invariants`);
  const nodes = new Map<bigint, Node>();
  const initial: Node[] = [];
  const actions = new Set<string>();
  const node = (s: { fingerprint: bigint; getRecord: () => Record<string, unknown>; getAlias: () => Record<string, unknown> | undefined }) => {
    let n = nodes.get(s.fingerprint);
    if (!n) nodes.set(s.fingerprint, (n = { vars: format({ ...s.getRecord(), ...s.getAlias() }), next: new Map() }));
    return n;
  };
  const result = await check({
    source,
    config: `INIT Init\nNEXT Next\nCHECK_DEADLOCK FALSE\n${invariants.map((i) => `INVARIANT ${i}`).join("\n")}\n${/^Alias ==/m.test(source) ? "ALIAS Alias\n" : ""}`,
    stateGraph: {
      addInitialState: (s) => void initial.push(node(s)),
      addStep: (from, to, action) => {
        const label = action!.label.split(" line ")[0]!;
        actions.add(label);
        const edges = node(from).next;
        const targets = edges.get(label) ?? [];
        if (!edges.has(label)) edges.set(label, targets);
        targets.push(node(to));
      },
    },
  });
  if (result.status !== "success") {
    const steps = result.violation?.trace.map((s, i) => `  ${i}. ${s.label?.split(" line ")[0] ?? "Init"}: ${show(format(s.state))}`);
    throw new Error(`${name}: ${result.status} ${result.violation?.name ?? result.failure?.message ?? ""}\n${steps?.join("\n") ?? ""}`);
  }
  return { name, invariants, initial, actions: [...actions], states: nodes.size };
}

type Model = Awaited<ReturnType<typeof explore>>;

function shows(model: Model, n: Node, seen: Seen): boolean {
  return Object.entries(seen).every(([k, v]) => {
    if (!(k in n.vars)) throw new Error(`${model.name}: the model has no variable ${k}`);
    return n.vars[k] === tlaValue(v);
  });
}

/** Runs one action in the code and returns the model state it lands in, or fails with both sides. */
async function step(model: Model, world: World, at: Node, action: string, path: string[]): Promise<Node> {
  path.push(action);
  const targets = at.next.get(action);
  if ((await world.act[action]!()) === false) {
    if (!targets) return at;
    fail(`${model.name}: the model enables ${action} but the code has nothing to run\n  steps: ${path.join(" ")}\n  before: ${show(at.vars)}`);
  }
  const seen = await world.see();
  const to = (targets ?? [at]).find((t) => shows(model, t, seen));
  if (to) return to;
  const want = targets?.map((t) => show(t.vars)) ?? ["no change (the model refuses this step)"];
  fail(`${model.name}: the code left the model\n  steps: ${path.join(" ")}\n  before: ${show(at.vars)}\n  code:   ${JSON.stringify(seen)}\n  model:  ${want.join("\n          ")}`);
}

async function fresh(model: Model, make: () => World | Promise<World>): Promise<[World, Node]> {
  const world = await make();
  const seen = await world.see();
  const at = model.initial.find((n) => shows(model, n, seen));
  if (!at) fail(`${model.name}: no initial state shows ${JSON.stringify(seen)}`);
  return [world, at];
}

/** The shortest actions leading from `from` to a state `goal` accepts. */
function route(from: Node, goal: (n: Node) => boolean): [action: string, to: Node][] | null {
  const came = new Map<Node, [Node, string] | null>([[from, null]]);
  for (const queue = [from]; queue.length > 0; ) {
    const n = queue.shift()!;
    if (goal(n)) {
      const path: [string, Node][] = [];
      for (let at = n, back = came.get(at); back; at = back[0], back = came.get(at)) path.unshift([back[1], at]);
      return path;
    }
    for (const [action, targets] of n.next) {
      for (const t of targets) {
        if (came.has(t)) continue;
        came.set(t, [n, action]);
        queue.push(t);
      }
    }
  }
  return null;
}

/**
 * Tries every action of the model in every state it reaches, on the real code, restarting a world when the rest
 * cannot be reached from where it is. A failure is replayed along the shortest route, so the steps reported are
 * few. Returns how much was covered; a driver that lacks an operation, or cannot follow the model, fails.
 */
export async function conforms(name: string, make: () => World | Promise<World>): Promise<{ states: number; pairs: number }> {
  const model = await explore(name);
  const driven = Object.keys((await make()).act);
  const undriven = model.actions.filter((a) => !driven.includes(a));
  if (undriven.length) throw new Error(`${name}: no operation drives ${undriven.join(" ")}`);
  const tried = new Map<Node, Set<string>>();
  // Refused actions first: they leave the state where it is, so one visit covers them all.
  const untried = (n: Node) => model.actions.filter((a) => !tried.get(n)?.has(a)).sort((a, b) => Number(n.next.has(a)) - Number(n.next.has(b)));
  for (;;) {
    let [world, at] = await fresh(model, make);
    const path: string[] = [];
    let covered = 0;
    try {
      for (let next = route(at, (n) => untried(n).length > 0); next; next = route(at, (n) => untried(n).length > 0)) {
        for (const [action] of next) at = await step(model, world, at, action, path);
        for (const action of untried(at)) {
          const before: Node = at;
          at = await step(model, world, before, action, path);
          (tried.get(before) ?? tried.set(before, new Set()).get(before)!).add(action);
          covered++;
          if (at !== before) break;
        }
      }
    } catch (e) {
      throw (await shortest(model, make, path)) ?? e;
    }
    if (covered === 0) break;
  }
  return { states: tried.size, pairs: [...tried.values()].reduce((n, s) => n + s.size, 0) };
}

/** The same failure reached by the shortest model route to the state it happened in, if the code repeats it. */
async function shortest(model: Model, make: () => World | Promise<World>, path: string[]): Promise<unknown> {
  let at = model.initial[0]!;
  for (const action of path.slice(0, -1)) at = at.next.get(action)?.[0] ?? at;
  const target = at;
  let [world, here] = await fresh(model, make);
  const short: string[] = [];
  try {
    for (const [action] of route(here, (n) => n === target) ?? []) here = await step(model, world, here, action, short);
    await step(model, world, here, path.at(-1)!, short);
  } catch (e) {
    return e;
  }
  return null;
}
