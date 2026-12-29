import { existsSync } from "node:fs";

const VALUE_FLAGS = new Set([
  "-c",
  "--config",
  "-r",
  "--reporter",
  "-t",
  "--testNamePattern",
  "--exclude",
  "--project",
  "--outputFile",
]);

/** Returns explicit test files from argv, skipping option values (including --exclude). Returns null if non-test args are present. */
export function requestedTestFiles(argv: string[]): string[] | null {
  const files: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg.startsWith("-")) {
      if (VALUE_FLAGS.has(arg)) i++;
      continue;
    }
    if (files.length === 0 && (arg === "run" || arg === "watch" || arg === "list")) continue;
    if (!/\.test\.ts$/.test(arg) || !existsSync(arg)) return null;
    files.push(arg);
  }
  return files;
}
