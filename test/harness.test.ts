// The test harness itself: every run starts Workers with a fresh local state on disk, and a mutation
// run starts hundreds. Each must leave nothing behind, or the runs fill the disk.
import { existsSync } from "node:fs";
import { inject, test, expect } from "vitest";
import { settings, startInstance, startSite } from "./global-setup";
import { base } from "./helpers";

test("each concurrent pool slot has its own endpoint and writable state", () => {
  const slots = inject("instances");
  expect(slots[Number(process.env.VITEST_POOL_ID) - 1]?.base).toBe(base);
  expect(new Set(slots.map((slot) => slot.base)).size).toBe(slots.length);
  expect(new Set(slots.map((slot) => slot.state)).size).toBe(slots.length);
  expect(process.env.HTMLGATE_D1_TEMPLATE_DIR).toBeTruthy();
  for (const slot of slots) expect(slot.state).not.toBe(process.env.HTMLGATE_D1_TEMPLATE_DIR);
});

test("stopping an Instance removes its local state directory", async () => {
  const inst = await startInstance(settings(inject("teamUrl")));
  expect(existsSync(inst.state)).toBe(true);
  await inst.stop();
  await inst.stop();
  expect(existsSync(inst.state)).toBe(false);
}, 120_000);

test("stopping the landing removes its local state directory", async () => {
  const site = await startSite();
  expect(existsSync(site.state)).toBe(true);
  await site.stop();
  await site.stop();
  expect(existsSync(site.state)).toBe(false);
}, 120_000);
