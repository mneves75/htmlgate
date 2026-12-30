// Does not compile when the API can answer with a code the CLI has no exit code for.
import { EXIT_CODES } from "../packages/cli/src/errors";
import type { ErrorCode } from "../src/http";

export const covered: Record<ErrorCode, number> = EXIT_CODES;
