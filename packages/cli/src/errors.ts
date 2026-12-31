/** What each error exits with. A code without an entry does not compile: here for the CLI's own, in test/error-codes.ts for the API's. */
export const EXIT_CODES = {
  unknown: 1,
  unauthorized: 2, invalid_token: 2, auth_required: 2,
  forbidden: 3,
  not_found: 4, version_not_found: 4, file_not_found: 4, file_unreadable: 4,
  rate_limited: 5, quota_exceeded: 5,
  html_too_large: 6, body_too_large: 6, site_too_large: 6, file_too_large: 6, title_too_long: 6, description_too_long: 6,
  invalid_arg: 7, invalid_slug: 7, invalid_json: 7, invalid_token_id: 7, html_required: 7, title_required: 7,
  metadata_only_on_patch: 7, ambiguous_upsert: 7, unsafe_path: 7, site_invalid: 7, invalid_expiry: 7, file_changed: 7,
  version_not_cas: 7, blob_missing: 7, sha256_mismatch: 7,
  network_error: 8, insecure_url: 8, https_required: 8, redirected: 8, bad_response: 8, server_error: 8, server_misconfigured: 8,
  internal_error: 8, busy: 8,
  precondition_failed: 9,
  cancelled: 130,
} as const;
export type Code = keyof typeof EXIT_CODES;

/** A newer Instance can send a code this CLI does not know. */
export const known = (code: string): code is Code => Object.hasOwn(EXIT_CODES, code);
export const exitCodeFor = (code: string): number => (known(code) ? EXIT_CODES[code] : 1);

export class CliError extends Error {
  readonly code: string;
  readonly hint: string | undefined;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: Code, message: string, opts: { hint?: string; details?: Record<string, unknown>; cause?: unknown } = {}) {
    super(message, { cause: opts.cause });
    this.name = "CliError";
    this.code = code;
    this.hint = opts.hint;
    this.details = opts.details;
  }
}
