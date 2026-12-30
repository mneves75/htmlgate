// The CLI's credential lock (packages/cli/src/config.ts) under interleavings fast-check draws: two commands write
// the store while a lock left by a command that died is still there. Every file operation is synchronous here, and
// one on the lock or the store waits for its turn, so a run is a function of the drawn turns.
import * as fsSync from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as fc from "fast-check";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { forget, paths, resolve, save } from "../packages/cli/src/config";

const gate = vi.hoisted(() => ({ pass: (): Promise<void> => Promise.resolve() }));

vi.mock("node:fs/promises", async () => {
  const fs = await import("node:fs");
  const shared = (path: unknown) => /credentials(\.lock.*)?$/.test(String(path));
  const at = async <T>(path: unknown, run: () => T): Promise<T> => {
    if (shared(path)) await gate.pass();
    return run();
  };
  return {
    chmod: async (path: string, mode: number) => fs.chmodSync(path, mode),
    lstat: async (path: string) => fs.lstatSync(path),
    mkdir: async (path: string, options: object) => fs.mkdirSync(path, options),
    stat: (path: string) => at(path, () => fs.statSync(path)),
    unlink: (path: string) => at(path, () => fs.unlinkSync(path)),
    rename: (from: string, to: string) => at(to, () => fs.renameSync(from, to)),
    open: (path: string, flags: string | number, mode?: number) =>
      at(path, () => {
        const fd = fs.openSync(path, flags, mode);
        return {
          stat: async () => fs.fstatSync(fd),
          read: async (buffer: Buffer, offset: number, length: number, position: number) => ({ bytesRead: fs.readSync(fd, buffer, offset, length, position) }),
          writeFile: async (data: string) => fs.writeFileSync(fd, data),
          sync: async () => {},
          close: async () => {
            try { fs.closeSync(fd); } catch { /* closed already: writeStore closes again when a rename fails */ }
          },
        };
      }),
  };
});

const TOKEN = `hg_${"a".repeat(40)}`;
const [A, OLD] = ["https://a.example.com", "https://old.example.com"] as const;
let root: string;

beforeAll(() => {
  root = fsSync.mkdtempSync(join(tmpdir(), "htmlgate-lock-"));
  // A command that waits for the lock sleeps 25 to 75 ms, which a drawn turn has no use for.
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void) => void setImmediate(run)) as never);
});
afterAll(() => {
  vi.restoreAllMocks();
  fsSync.rmSync(root, { recursive: true, force: true });
});

/** Runs the commands together, releasing one waiting operation at a time: the drawn ones first, then in turn. */
async function interleave(turns: number[], commands: () => Promise<unknown>[]): Promise<void> {
  const waiting: (() => void)[] = [];
  gate.pass = () => new Promise<void>((r) => void waiting.push(r));
  const state = { done: false };
  const all = Promise.all(commands()).finally(() => (state.done = true));
  for (let i = 0; !state.done; ) {
    await new Promise(setImmediate);
    if (waiting.length === 0) continue;
    waiting.splice((turns[i] ?? i) % waiting.length, 1)[0]!();
    i++;
  }
  gate.pass = () => Promise.resolve();
  await all;
}

// A logout that another command's write undid would leave its token on disk.
test("two commands that find an abandoned lock both take effect: a login is stored and a logout stays out", async () => {
  let run = 0;
  await fc.assert(
    fc.property(fc.array(fc.nat(1), { minLength: 20, maxLength: 20 }), async (turns) => {
      const env = { XDG_CONFIG_HOME: join(root, String(run++)) };
      const p = paths(root, env);
      await save(p, OLD, TOKEN);
      fsSync.writeFileSync(`${p.store}.lock`, "");
      fsSync.utimesSync(`${p.store}.lock`, new Date(0), new Date(0));
      await interleave(turns, () => [save(p, A, TOKEN), forget(p, OLD)]);
      expect(Object.keys(JSON.parse(fsSync.readFileSync(p.store, "utf8")).instances)).toEqual([A]);
      expect(fsSync.readdirSync(dirname(p.store))).toEqual(["credentials"]);
      expect((await resolve(p, env)).api_url).toBe(A);
    }),
    { numRuns: 200, seed: 1 },
  );
}, 60_000);

// A command that died while removing an abandoned lock leaves its claim: the next one must say so, not spin.
test.each([["a running command holds the lock", false], ["a dead command left its claim", true]])("when %s, the wait ends, names both files to delete and leaves the store as it was", async (_name, dead) => {
  const p = paths(root, { XDG_CONFIG_HOME: join(root, `held-${dead}`) });
  await save(p, OLD, TOKEN);
  const before = fsSync.readFileSync(p.store, "utf8");
  fsSync.writeFileSync(`${p.store}.lock`, "");
  if (dead) {
    fsSync.writeFileSync(`${p.store}.lock.claim`, "");
    fsSync.utimesSync(`${p.store}.lock`, new Date(0), new Date(0));
  }
  let now = Date.now();
  const clock = vi.spyOn(Date, "now").mockImplementation(() => (now += 1_000));
  await expect(save(p, A, TOKEN)).rejects.toThrow(/lock is held by another.*delete it and .*\.claim/);
  clock.mockRestore();
  expect(fsSync.readFileSync(p.store, "utf8")).toBe(before);
});
