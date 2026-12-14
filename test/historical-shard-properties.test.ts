import { spawnSync } from "node:child_process";
import { expect, test } from "vitest";

function preflight(index: number, total: number) {
  const shard = `${index}/${total}`;
  const run = spawnSync(process.execPath, ["scripts/mutate.mjs", "--shard", shard, "--check"], {
    encoding: "utf8", timeout: 10_000,
  });
  expect(run.error, shard).toBeUndefined();
  expect(run.signal, shard).toBeNull();
  const counts = run.stdout.split("\n")[0]?.match(/^Shard [0-9]+\/[0-9]+: (\d+) of (\d+) mutations$/);
  expect(counts, run.stderr + run.stdout).not.toBeNull();
  return { status: run.status, selected: Number(counts![1]), available: Number(counts![2]), output: run.stdout + run.stderr };
}

test.each([1, 2, 3, 7])("a %i-shard preflight accounts for the full mutation set", (total) => {
  const shards = Array.from({ length: total }, (_, i) => preflight(i + 1, total));
  const available = shards[0]!.available;
  expect(available).toBeGreaterThanOrEqual(total);
  for (const shard of shards) {
    expect(shard.status, shard.output).toBe(0);
    expect(shard.selected).toBeGreaterThan(0);
    expect(shard.available).toBe(available);
    expect(shard.output).toContain(`Verified ${shard.selected} unique mutation anchors`);
  }
  expect(shards.reduce((sum, shard) => sum + shard.selected, 0)).toBe(available);
});

test.each([1_000_000, 2 ** 32, 2 ** 32 + 1, Number.MAX_SAFE_INTEGER])(
  "a %i-shard preflight has exactly one mutation per occupied bucket",
  (total) => {
    const first = preflight(1, total);
    expect(first.status, first.output).toBe(0);
    expect(first.available).toBeLessThan(total);
    expect(first.selected).toBe(1);

    const lastOccupied = preflight(first.available, total);
    expect(lastOccupied.status, lastOccupied.output).toBe(0);
    expect(lastOccupied.selected).toBe(1);
    for (const index of [first.available + 1, total]) {
      const empty = preflight(index, total);
      expect(empty.status, empty.output).toBe(1);
      expect(empty.selected).toBe(0);
      expect(empty.output).toContain("matched 0 mutations");
    }
  },
);
