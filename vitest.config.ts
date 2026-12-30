import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // Wrangler's `Data` rule: an imported .jpg is its bytes.
  plugins: [{
    name: "data-modules",
    enforce: "pre",
    load: (id) => (id.endsWith(".jpg") ? `export default Uint8Array.from(atob("${readFileSync(id).toString("base64")}"), (c) => c.charCodeAt(0)).buffer;` : null),
  }],
  resolve: {
    alias: { "cloudflare:workers": fileURLToPath(new URL("test/cloudflare-workers-shim.ts", import.meta.url)) },
  },
  test: {
    include: ["test/**/*.test.ts"],
    globalSetup: ["test/setup.ts"],
    setupFiles: ["test/awaited-properties.ts"],
    maxWorkers: Math.min(availableParallelism(), 8),
    // A shared host can stall a request for seconds with nothing wrong. Speed is `pnpm run bench`'s job.
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
