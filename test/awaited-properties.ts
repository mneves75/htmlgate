// Since fast-check 5, `fc.assert` always returns a promise: one that is not awaited lets its test pass whatever the
// property does. Every test file loads this, which fails a test that ends while a property is still running.
import * as fc from "fast-check";
import { afterEach } from "vitest";

let running = 0;
fc.installGlobalPlugin(() => ({ beforeAll: () => void running++, afterAll: () => void running-- }));

afterEach(() => {
  const left = running;
  running = 0;
  if (left > 0) throw new Error(`${left} fc.assert still running when its test ended: await it`);
});
