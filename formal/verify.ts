#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { accessSync, constants, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript-classic";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// Avoid starting a second Node process for each model and replay. Use the
// executable selected by the pinned package or defer to its launcher.
function everystateCommand() {
  const exe = process.platform === "win32" ? "everystate.exe" : "everystate";
  const native = join(ROOT, "node_modules", "everystate", "native", `${process.platform}-${process.arch}`, exe);
  try {
    accessSync(native, constants.X_OK);
    return native;
  } catch {
    return join(ROOT, "node_modules", ".bin", "everystate");
  }
}
const EVERYSTATE = everystateCommand();

export type ModelName =
  | "StoreLifecycle"
  | "RevokeAllContainment"
  | "TicketAccess"
  | "SetupOwnership"
  | "ViewerExport"
  | "ApiWriteLifecycle"
  | "EraseSweepLifecycle"
  | "ZipInflateAbort"
  | "AudienceLifecycle"
  | "ShareSettingsConcurrency"
  | "TokenScopeEnforcement"
  | "CasBlobLifecycle"
  | "UiAssetDelivery"
  | "BoardRequest"
  | "InventoryPagination"
  | "ShareSettingsClient"
  | "BodyCacheLifecycle"
  | "CasUploadNegotiation";

export type StoreBugVariant =
  | "none"
  | "expire-views-after-versions"
  | "count-view-without-live-guard"
  | "add-version-rechecks-live"
  | "claim-expired-reservation"
  | "empty-trash-ignores-cas"
  | "due-now-same-ms-race"
  | "due-now-two-empty-trash-race"
  | "due-now-drops-nonce";

export type RevokeBugVariant =
  | "none"
  | "sessions-last"
  | "write-skips-token"
  | "mint-skips-marker"
  | "marker-after-tokens"
  | "erase-skips-marker";

export type TicketBugVariant =
  | "none"
  | "skip-allowlist"
  | "expired-serves-file"
  | "grace-on-subresource"
  | "public-serves-gated";

export type SetupBugVariant =
  | "none"
  | "adopt-foreign-storage"
  | "open-before-access"
  | "migrate-foreign-worker";

export type ViewerBugVariant =
  | "none"
  | "script-on-viewer"
  | "modals-on-raw"
  | "pdf-leaks-gated"
  | "same-origin-share"
  | "ticket-in-pdf-url";

export type ApiWriteBugVariant =
  | "none"
  | "skip-recheck-on-429"
  | "skip-recheck-on-throw"
  | "fail-open-on-recheck-error"
  | "recheck-skipped-on-404"
  | "skip-empty-trash-on-throw"
  | "recheck-on-exempt-response";

export type EraseSweepBugVariant =
  | "none"
  | "no-erase-sweeps-ledger"
  | "delete-sweep-before-r2-delete"
  | "no-backoff-hol-block";

export type ZipInflateBugVariant =
  | "none"
  | "no-sibling-cancel"
  | "forget-release-lock"
  | "swallow-error-on-abort";

type AudienceBugVariant =
  | "skip-current-audience"
  | "use-latest-version"
  | "skip-settings-token-fence"
  | "legacy-unpublish-widens";

export type ShareSettingsBugVariant =
  | "none"
  | "skip-revocation-fence"
  | "skip-revision-check"
  | "allow-access-without-revision"
  | "conflict-before-stale"
  | "non-monotonic-revision"
  | "tags-overwrite-visibility";

export type TokenScopeBugVariant =
  | "none"
  | "allow-public-write-bypass"
  | "expired-token-read"
  | "chain-truncation"
  | "role-widening"
  | "slug-oracle";

export type CasBlobBugVariant =
  | "none"
  | "claim-expired-blob"
  | "decrement-deletes-inflight-lease"
  | "delete-live-ref-blob"
  | "cross-scope-blob-oracle"
  | "clone-inherits-public";

export type AnyBugVariant =
  | StoreBugVariant
  | RevokeBugVariant
  | TicketBugVariant
  | SetupBugVariant
  | ViewerBugVariant
  | ApiWriteBugVariant
  | EraseSweepBugVariant
  | ZipInflateBugVariant
  | AudienceBugVariant
  | ShareSettingsBugVariant
  | TokenScopeBugVariant
  | CasBlobBugVariant
  | "split-quoted-comma"
  | "ignore-weak"
  | "first-only"
  | "head-sends-body"
  | "late-success"
  | "late-error"
  | "discard-on-failure"
  | "retry-on-401"
  | "retain-data-on-401"
  | "keep-emails-on-401"
  | "swallow-reload-401"
  | "swallow-reload-stale"
  | "cache-before-auth"
  | "serve-stale-after-erase"
  | "serve-after-revoke"
  | "skip-toctou-digest-check"
  | "publish-with-missing-blob"
  | "finish-incomplete-page"
  | "follow-repeated-cursor";

export interface Violation {
  invariant: string;
  reason: string;
  trace: string[];
}

export interface CheckResult {
  model: ModelName;
  variant: AnyBugVariant;
  ok: boolean;
  statesExplored: number;
  transitionsExplored: number;
  violation?: Violation;
}

export interface ConformanceFinding {
  codeFile: string;
  symbol: string;
  model: ModelName;
  detectedVariant: AnyBugVariant;
  detail: string;
}

export const ALL_MODELS: readonly ModelName[] = [
  "StoreLifecycle",
  "RevokeAllContainment",
  "TicketAccess",
  "SetupOwnership",
  "ViewerExport",
  "ApiWriteLifecycle",
  "EraseSweepLifecycle",
  "ZipInflateAbort",
  "AudienceLifecycle",
  "ShareSettingsConcurrency",
  "TokenScopeEnforcement",
  "CasBlobLifecycle",
  "UiAssetDelivery",
  "BoardRequest",
  "InventoryPagination",
  "ShareSettingsClient",
  "BodyCacheLifecycle",
  "CasUploadNegotiation",
];

export const HISTORICAL_STORE_BUGS: readonly { bug: StoreBugVariant; expectedInvariant: string; source: string }[] = [
  { bug: "expire-views-after-versions", expectedInvariant: "ExpireBatchIsolation", source: "commit b46fab1 (v0.1.7)" },
  { bug: "count-view-without-live-guard", expectedInvariant: "NoOrphanViewsAfterPurgeOrErase", source: "commit b46fab1 (v0.1.7)" },
  { bug: "add-version-rechecks-live", expectedInvariant: "ShareVersionConsistency", source: "plan 008 / mutation #187" },
  { bug: "claim-expired-reservation", expectedInvariant: "NoDanglingVersionBody", source: "mutation #75" },
  { bug: "empty-trash-ignores-cas", expectedInvariant: "NoLostReledgeredTrash", source: "Store.emptyTrash race" },
  { bug: "due-now-same-ms-race", expectedInvariant: "NoLostReledgeredTrash", source: "found by model checker (Store.dueNow same-ms conflict)" },
  { bug: "due-now-two-empty-trash-race", expectedInvariant: "NoLostReledgeredTrash", source: "v0.1.23 audit STORE-01 (two concurrent emptyTrash workers racing dueNow)" },
  { bug: "due-now-drops-nonce", expectedInvariant: "NoLostReledgeredTrash", source: "v0.1.23 audit STORE-01 (dueNow ON CONFLICT fails to rotate nonce)" },
];

export const HISTORICAL_REVOKE_BUGS: readonly { bug: RevokeBugVariant; expectedInvariant: string; source: string }[] = [
  { bug: "sessions-last", expectedInvariant: "ContainmentNoPostRevokeCredential", source: "commit 17a60d6 (v0.1.18 F-03)" },
  { bug: "write-skips-token", expectedInvariant: "ContainmentNoPostRevokeWrite", source: "2026-11-25 audit H2-1 (write in flight across revocation)" },
  { bug: "mint-skips-marker", expectedInvariant: "ContainmentNoPostRevokeCredential", source: "2026-11-27 audit P-15 (token creation in flight across revoke-all)" },
  { bug: "marker-after-tokens", expectedInvariant: "ContainmentNoPostRevokeCredential", source: "2026-11-27 audit P-15 (revocation time recorded after the token sweep)" },
  { bug: "erase-skips-marker", expectedInvariant: "ContainmentNoPostRevokeErase", source: "2026-11-29 TLA+ formal audit (POST /erase unfenced against revocations)" },
];

export const HISTORICAL_TICKET_BUGS: readonly { bug: TicketBugVariant; expectedInvariant: string; source: string }[] = [
  { bug: "skip-allowlist", expectedInvariant: "NoServedFileOffAllowlist", source: "Gated site Allowlist revocation" },
  { bug: "expired-serves-file", expectedInvariant: "NoServedFileOnExpiredOrBadTicket", source: "Expired ticket must never serve file bytes" },
  { bug: "grace-on-subresource", expectedInvariant: "GraceRedirectOnlyLiveNavigate", source: "Subresource fetches must never redirect on expired ticket" },
  { bug: "public-serves-gated", expectedInvariant: "NoGatedLeakOnPublicPrefix", source: "Public /p/ prefix must never serve Gated shares" },
];

export const HISTORICAL_SETUP_BUGS: readonly { bug: SetupBugVariant; expectedInvariant: string; source: string }[] = [
  { bug: "adopt-foreign-storage", expectedInvariant: "NoForeignAdoption", source: "setup.mjs bootstrap storage proof" },
  { bug: "open-before-access", expectedInvariant: "NoUnguardedOpenWorker", source: "setup.mjs closed bootstrap deploy before Access" },
  { bug: "migrate-foreign-worker", expectedInvariant: "NoForeignAdoption", source: "setup.mjs ownership verification before D1 migrations" },
];

export const HISTORICAL_VIEWER_BUGS: readonly { bug: ViewerBugVariant; expectedInvariant: string; source: string }[] = [
  { bug: "script-on-viewer", expectedInvariant: "InstanceNeverRunsScript", source: "Instance pages stay zero-script (default-src 'none')" },
  { bug: "modals-on-raw", expectedInvariant: "ModalsOnlyOnExplicitPdfRoute", source: "allow-modals only on explicit /pdf export route, never /raw" },
  { bug: "pdf-leaks-gated", expectedInvariant: "NoUnauthorizedExport", source: "Public /p/:slug/pdf must never export Gated shares" },
  { bug: "same-origin-share", expectedInvariant: "ShareAlwaysOpaqueSandbox", source: "issue #12: Share content must stay opaque sandbox" },
  { bug: "ticket-in-pdf-url", expectedInvariant: "NoTicketInPrintableUrl", source: "2026-11-30 audit M1: Gated Site PDF top-level URL must never carry a ticket" },
];

export const HISTORICAL_API_WRITE_BUGS: readonly { bug: ApiWriteBugVariant; expectedInvariant: string; source: string }[] = [
  { bug: "skip-recheck-on-429", expectedInvariant: "RevokedTokenNeverLearnsFailureCause", source: "2026-11-25 audit H2-1 (429 rate-limited response must still recheck token liveness)" },
  { bug: "skip-recheck-on-throw", expectedInvariant: "RevokedTokenNeverLearnsFailureCause", source: "2026-11-25 audit H2-1 (route/limit throw must still recheck token liveness)" },
  { bug: "fail-open-on-recheck-error", expectedInvariant: "RecheckFailureAlwaysFailsClosed503", source: "src/api.ts: post-write tokenLive DB failure must fail closed with 503" },
  { bug: "recheck-skipped-on-404", expectedInvariant: "RevokedTokenNeverLearnsFailureCause", source: "src/api.ts: non-ok responses (e.g. 404/400/413/507) must recheck token liveness" },
  { bug: "skip-empty-trash-on-throw", expectedInvariant: "EmptyTrashAlwaysScheduledWhenRouteRan", source: "src/api.ts: finally must always schedule emptyTrash when route ran" },
];

export const HISTORICAL_ERASE_SWEEP_BUGS: readonly { bug: EraseSweepBugVariant; expectedInvariant: string; source: string }[] = [
  { bug: "no-erase-sweeps-ledger", expectedInvariant: "NoSilentOrphanAfterSweepClears", source: "migrations/0010_erase_sweeps.sql: hard erase must record persistent erase_sweeps ledger" },
  { bug: "delete-sweep-before-r2-delete", expectedInvariant: "NoSilentOrphanAfterSweepClears", source: "src/store.ts eraseBodies: R2 delete and trash cleanup must precede deleting erase_sweeps" },
  { bug: "no-backoff-hol-block", expectedInvariant: "NoHeadOfLineBlocking", source: "src/store.ts drainEraseSweeps: failing slug must back off so later due slugs proceed" },
];

export const HISTORICAL_ZIP_INFLATE_BUGS: readonly { bug: ZipInflateBugVariant; expectedInvariant: string; source: string }[] = [
  { bug: "no-sibling-cancel", expectedInvariant: "AbortCancelsAllActiveSiblings", source: "src/zip.ts: aborting a batch must cancel all active sibling stream readers" },
  { bug: "forget-release-lock", expectedInvariant: "NoLeakedReaderLock", source: "src/zip.ts: verifyBytes finally must always release reader lock" },
  { bug: "swallow-error-on-abort", expectedInvariant: "ErrorAlwaysPropagates", source: "src/zip.ts: SiteError must rethrow before checking batch aborted state" },
];

export const HISTORICAL_SHARE_SETTINGS_BUGS: readonly { bug: ShareSettingsBugVariant; expectedInvariant: string; source: string }[] = [
  { bug: "skip-revocation-fence", expectedInvariant: "NoStaleSignInCommit", source: "src/store.ts updateSettingsAtomic: must fence author edits with NOT_REVOKED_SINCE" },
  { bug: "skip-revision-check", expectedInvariant: "NoLostUpdateOnAccess", source: "src/store.ts updateSettingsStatement: must enforce changed_at = ? when expectedRevision is set" },
  { bug: "allow-access-without-revision", expectedInvariant: "AccessRequiresExpectedRevision", source: "src/ui-api.ts / src/store.ts: access changes must fail closed without expectedRevision" },
  { bug: "conflict-before-stale", expectedInvariant: "StaleTakesPrecedenceOverConflictAndMissing", source: "src/state-machines.ts decideShareSettingsOutcome: stale sign-in must precede 409/404" },
  { bug: "non-monotonic-revision", expectedInvariant: "RevisionStrictlyMonotonicOnCommit", source: "src/store.ts updateSettingsStatement: changed_at must advance via MAX(?, changed_at + 1)" },
  { bug: "tags-overwrite-visibility", expectedInvariant: "TagsOnlyPreservesAccessMode", source: "src/store.ts updateSettingsStatement: tags-only edits must preserve public/read_scope" },
];

export const HISTORICAL_TOKEN_SCOPE_BUGS: readonly { bug: TokenScopeBugVariant; expectedInvariant: string; source: string }[] = [
  { bug: "allow-public-write-bypass", expectedInvariant: "NoWriteToPublicWithoutPermission", source: "src/store.ts addVersion: must enforce (public = 0 OR ?) at commit time" },
  { bug: "expired-token-read", expectedInvariant: "NoReadWhenExpiredOrRevoked", source: "src/store.ts / src/api.ts: expired token must fail with 401 on reads and writes" },
  { bug: "chain-truncation", expectedInvariant: "NoTruncatedChainAccepted", source: "src/capability.ts: terminal signature must bind leaf key over entire chain" },
  { bug: "role-widening", expectedInvariant: "NoRoleWidening", source: "src/capability.ts: child link must never exceed parent role rank" },
  { bug: "slug-oracle", expectedInvariant: "NoOutOfScopeOracle", source: "src/api.ts / src/store.ts: out-of-scope slug requests must answer 404" },
];

export const HISTORICAL_CAS_BLOB_BUGS: readonly { bug: CasBlobBugVariant; expectedInvariant: string; source: string }[] = [
  { bug: "claim-expired-blob", expectedInvariant: "NoDanglingCasBlob", source: "src/store.ts casLiveBlobCheck: commit must enforce live ref_count > 0 or unexpired BLOB_LEASE" },
  { bug: "decrement-deletes-inflight-lease", expectedInvariant: "InFlightLeaseProtectedFromDecrement", source: "src/store.ts eraseShare/expire/casPruneVersionStatements: DELETE FROM blobs must stay fenced to affected version_blobs" },
  { bug: "delete-live-ref-blob", expectedInvariant: "NoDanglingCasBlob", source: "src/store.ts emptyTrash/eraseShare: never delete or trash blobs while ref_count > 0" },
  { bug: "cross-scope-blob-oracle", expectedInvariant: "NoCrossScopeBlobOracle", source: "src/store.ts checkBlobs: restricted tokens must query only their own live version_blobs" },
  { bug: "clone-inherits-public", expectedInvariant: "CloneAlwaysPrivateOrGated", source: "src/store.ts cloneShare/insertShareStatement: cloned Shares always initialize public = 0" },
];

export const ALL_BUG_REPLAYS: readonly { model: ModelName; bug: AnyBugVariant; expectedInvariant: string; source: string }[] = [
  ...HISTORICAL_STORE_BUGS.map((b) => ({ model: "StoreLifecycle" as const, ...b })),
  ...HISTORICAL_REVOKE_BUGS.map((b) => ({ model: "RevokeAllContainment" as const, ...b })),
  ...HISTORICAL_TICKET_BUGS.map((b) => ({ model: "TicketAccess" as const, ...b })),
  ...HISTORICAL_SETUP_BUGS.map((b) => ({ model: "SetupOwnership" as const, ...b })),
  ...HISTORICAL_VIEWER_BUGS.map((b) => ({ model: "ViewerExport" as const, ...b })),
  ...HISTORICAL_API_WRITE_BUGS.map((b) => ({ model: "ApiWriteLifecycle" as const, ...b })),
  { model: "ApiWriteLifecycle", bug: "recheck-on-exempt-response", expectedInvariant: "ExemptRouteResponseCompletesImmediately", source: "abstract control: an extra token lookup after a successful write or a route's 401" },
  ...HISTORICAL_ERASE_SWEEP_BUGS.map((b) => ({ model: "EraseSweepLifecycle" as const, ...b })),
  ...HISTORICAL_ZIP_INFLATE_BUGS.map((b) => ({ model: "ZipInflateAbort" as const, ...b })),
  { model: "AudienceLifecycle", bug: "skip-current-audience", expectedInvariant: "TicketUsesCurrentAudience", source: "abstract control: skip the current recipient check" },
  { model: "AudienceLifecycle", bug: "use-latest-version", expectedInvariant: "TicketUsesClaimedVersion", source: "abstract control: replace ticket Version with latest" },
  { model: "AudienceLifecycle", bug: "skip-settings-token-fence", expectedInvariant: "SettingsCommitRequiresLiveToken", source: "abstract control: authorize settings only at request start" },
  { model: "AudienceLifecycle", bug: "legacy-unpublish-widens", expectedInvariant: "LegacyUnpublishPreservesNarrowAudience", source: "abstract control: reset a narrow audience on legacy unpublish" },
  ...HISTORICAL_SHARE_SETTINGS_BUGS.map((b) => ({ model: "ShareSettingsConcurrency" as const, ...b })),
  ...HISTORICAL_TOKEN_SCOPE_BUGS.map((b) => ({ model: "TokenScopeEnforcement" as const, ...b })),
  ...HISTORICAL_CAS_BLOB_BUGS.map((b) => ({ model: "CasBlobLifecycle" as const, ...b })),
  { model: "UiAssetDelivery", bug: "split-quoted-comma", expectedInvariant: "NoSpurious304", source: "commit 1bd3d39: quoted commas do not delimit validators" },
  { model: "UiAssetDelivery", bug: "ignore-weak", expectedInvariant: "MatchingRequestRevalidates", source: "control: require a strong tag" },
  { model: "UiAssetDelivery", bug: "first-only", expectedInvariant: "MatchingRequestRevalidates", source: "control: ignore later validators" },
  { model: "UiAssetDelivery", bug: "head-sends-body", expectedInvariant: "HeadNeverSendsBody", source: "control: respond to HEAD as GET" },
  { model: "BoardRequest", bug: "late-success", expectedInvariant: "KeepLastSuccess", source: "control: canceled search replaces a newer result" },
  { model: "BoardRequest", bug: "late-error", expectedInvariant: "LoadingTracksLatest", source: "control: canceled failure ends the current search" },
  { model: "BoardRequest", bug: "discard-on-failure", expectedInvariant: "KeepLastSuccess", source: "control: failed request restores the initial page" },
  { model: "BoardRequest", bug: "retry-on-401", expectedInvariant: "Auth401NeverRetries", source: "v0.8.1 45c3df2: 401 must expire session without retrying" },
  { model: "BoardRequest", bug: "retain-data-on-401", expectedInvariant: "ExpiredClearsAndNoRetry", source: "v0.8.1 45c3df2: 401 must clear cached and displayed board data" },
  { model: "ShareSettingsClient", bug: "keep-emails-on-401", expectedInvariant: "Save401ExpiresSession", source: "v0.9.0 tla-ts counterexample: ShareSettingsApp save() kept private emails/tags on session_expired" },
  { model: "ShareSettingsClient", bug: "swallow-reload-401", expectedInvariant: "Reload401ExpiresSession", source: "v0.9.0 ShareSettingsApp handleReloadLatest() swallowed session_expired" },
  { model: "ShareSettingsClient", bug: "swallow-reload-stale", expectedInvariant: "ReloadStaleDistinguished", source: "v0.9.0 ShareSettingsApp handleReloadLatest() swallowed stale_sign_in" },
  { model: "BodyCacheLifecycle", bug: "cache-before-auth", expectedInvariant: "NeverServesUnauthorized", source: "abstract control: BodyCache lookup before D1 auth check" },
  { model: "BodyCacheLifecycle", bug: "serve-stale-after-erase", expectedInvariant: "NeverServesStaleOrErased", source: "abstract control: erase must purge BodyCache" },
  { model: "BodyCacheLifecycle", bug: "serve-after-revoke", expectedInvariant: "NeverServesUnauthorized", source: "abstract control: revoked access must not read BodyCache" },
  { model: "CasUploadNegotiation", bug: "skip-toctou-digest-check", expectedInvariant: "NeverPublishesUnverified", source: "v0.9.0 lazy CAS upload: must re-verify SHA-256 and size before PUT" },
  { model: "CasUploadNegotiation", bug: "publish-with-missing-blob", expectedInvariant: "NeverPublishesUnverified", source: "abstract control: manifest publish before missing blob upload completes" },
  { model: "InventoryPagination", bug: "finish-incomplete-page", expectedInvariant: "ReportRequiresTerminalPage", source: "legacy inventory stopped and returned partial results when pagination metadata or a cursor was missing" },
  { model: "InventoryPagination", bug: "follow-repeated-cursor", expectedInvariant: "EachContinuationIsFresh", source: "abstract control: follow a cursor already seen earlier in the same scan" },
];

function parseEverystateOutput(model: ModelName, variant: AnyBugVariant, output: string, ok: boolean): CheckResult {
  const stats = /(\d+)\s+states generated,\s+(\d+)\s+distinct states found/.exec(output);
  const transitionsExplored = stats ? Number(stats[1]) : 0;
  const statesExplored = stats ? Number(stats[2]) : 0;
  if (ok) {
    if (!output.includes("Model checking completed. No error has been found.") || statesExplored <= 0) {
      throw new Error(`everystate produced incomplete completion output for ${model} (${variant}):\n${output}`);
    }
    return { model, variant, ok: true, statesExplored, transitionsExplored };
  }
  const invMatch = /Error:\s+Invariant\s+([A-Za-z0-9_]+)\s+is violated\./.exec(output);
  const invariant = invMatch?.[1] ?? "UNKNOWN_VIOLATION";
  const trace = [...output.matchAll(/^State\s+(\d+):\s*(.+)$/gm)].map((m) => `State ${m[1]}: ${m[2]}`);
  return {
    model,
    variant,
    ok: false,
    statesExplored,
    transitionsExplored,
    violation: {
      invariant,
      reason: invMatch ? invMatch[0] : output.trim().split("\n").slice(-3).join(" | "),
      trace: trace.length > 0 ? trace : ["(see everystate trace)"],
    },
  };
}

export function checkTlaModel(model: ModelName, variant: AnyBugVariant = "none", root = ROOT): CheckResult {
  const tlaDir = join(root, "formal", "tla");
  const tlaPath = join(tlaDir, `${model}.tla`);
  const baseCfgPath = join(tlaDir, `${model}.cfg`);
  let cfgPath = baseCfgPath;
  let tmpDir: string | null = null;
  try {
    if (variant !== "none") {
      tmpDir = mkdtempSync(join(tmpdir(), "htmlgate-tla-"));
      cfgPath = join(tmpDir, `${model}.cfg`);
      const cfg = readFileSync(baseCfgPath, "utf8").replace(/BugVariant\s*=\s*"[^"]*"/, `BugVariant = "${variant}"`);
      writeFileSync(cfgPath, cfg, "utf8");
    }
    const cleanEnv = { ...process.env };
    delete cleanEnv.EVERYSTATE_BINARY;
    try {
      const stdout = execFileSync(EVERYSTATE, ["-workers", "auto", "-deadlock", "-config", cfgPath, tlaPath], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        env: cleanEnv,
        timeout: 60_000,
      });
      return parseEverystateOutput(model, variant, stdout, true);
    } catch (err: unknown) {
      const e = err as { status?: number; signal?: string; code?: string; stdout?: string; stderr?: string };
      if (e.signal || e.code === "ETIMEDOUT") {
        throw new Error(`everystate timed out or was killed (${e.signal ?? e.code}) on ${model} (${variant})`, { cause: err });
      }
      const combined = `${e.stdout ?? ""}\n${e.stderr ?? ""}`;
      if (e.status === 12 && /Error:\s+Invariant\s+[A-Za-z0-9_]+\s+is violated\./.test(combined)) {
        return parseEverystateOutput(model, variant, combined, false);
      }
      throw new Error(`everystate failed on ${model} (${variant}) with exit ${e.status ?? "unknown"}:\n${combined}`, { cause: err });
    }
  } finally {
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  }
}

export const checkStoreModel = (variant: StoreBugVariant = "none") => checkTlaModel("StoreLifecycle", variant);
export const checkRevokeAllModel = (variant: RevokeBugVariant = "none") => checkTlaModel("RevokeAllContainment", variant);

function extractBody(source: string, fileName: string, kind: "method" | "function" | "const", name: string): string {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, fileName.endsWith(".ts") ? ts.ScriptKind.TS : ts.ScriptKind.JS);
  let found = "";
  const visit = (node: ts.Node) => {
    if (found) return;
    if (kind === "method" && ts.isMethodDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name) {
      found = node.getText(sf);
      return;
    }
    if (kind === "function" && ts.isFunctionDeclaration(node) && node.name?.text === name) {
      found = node.getText(sf);
      return;
    }
    if (kind === "const" && ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name) {
      found = node.getText(sf);
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

function callStartsInBody(
  source: string,
  fileName: string,
  kind: "method" | "function" | "const",
  name: string,
  callee: string,
): number[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, fileName.endsWith(".ts") ? ts.ScriptKind.TS : ts.ScriptKind.JS);
  let target: ts.Node | undefined;
  const findTarget = (node: ts.Node) => {
    if (target) return;
    if (kind === "method" && ts.isMethodDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name) {
      target = node;
      return;
    }
    if (kind === "function" && ts.isFunctionDeclaration(node) && node.name?.text === name) {
      target = node;
      return;
    }
    if (kind === "const" && ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name) {
      target = node;
      return;
    }
    ts.forEachChild(node, findTarget);
  };
  findTarget(sf);
  if (!target) return [];
  const positions: number[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.expression.getText(sf) === callee) {
      positions.push(node.getStart(sf));
    }
    ts.forEachChild(node, visit);
  };
  visit(target);
  return positions;
}

export interface ConformanceSources {
  store: string;
  token: string;
  index?: string;
  pages?: string;
  setup?: string;
  api?: string;
  zip?: string;
  stateMachines?: string;
  uiApi?: string;
  shareSettings?: string;
  inventory?: string;
  cliFiles?: string;
  cliApi?: string;
  cache?: string;
}

export function detectCodeDeviationsFromSource(
  store: string,
  token: string,
  extra?: Omit<ConformanceSources, "store" | "token">,
): ConformanceFinding[] {
  const findings: ConformanceFinding[] = [];

  const expireBlock = extractBody(store, "src/store.ts", "method", "expire");
  const delViewsAt = expireBlock.indexOf("DELETE FROM share_views");
  const delVersionsAt = expireBlock.indexOf("DELETE FROM versions");
  if (delViewsAt === -1 || delVersionsAt === -1 || delViewsAt > delVersionsAt) {
    findings.push({
      codeFile: "src/store.ts",
      symbol: "Store.expire",
      model: "StoreLifecycle",
      detectedVariant: "expire-views-after-versions",
      detail: "DELETE FROM share_views must run before DELETE FROM versions inside Store.expire().",
    });
  }

  const countViewBlock = extractBody(store, "src/store.ts", "method", "countView");
  if (!/WHERE EXISTS\s*\(\s*SELECT 1 FROM shares WHERE slug = \?1 AND \$\{live\(\)\}\s*\)/.test(countViewBlock)) {
    findings.push({
      codeFile: "src/store.ts",
      symbol: "Store.countView",
      model: "StoreLifecycle",
      detectedVariant: "count-view-without-live-guard",
      detail: "Store.countView() must guard its INSERT with WHERE EXISTS (SELECT 1 FROM shares WHERE slug = ?1 AND ${live()}).",
    });
  }

  const addVersionBlock = extractBody(store, "src/store.ts", "method", "addVersion");
  const updateAt = addVersionBlock.indexOf("UPDATE shares SET");
  const updatePart = updateAt === -1 ? "" : addVersionBlock.slice(updateAt);
  if (!updatePart || updatePart.includes("${live()}")) {
    findings.push({
      codeFile: "src/store.ts",
      symbol: "Store.addVersion",
      model: "StoreLifecycle",
      detectedVariant: "add-version-rechecks-live",
      detail: "Store.addVersion() statement 2 must follow WROTE and never re-check ${live()} after statement 1.",
    });
  }

  const reservedDecl = extractBody(store, "src/store.ts", "const", "RESERVED");
  if (!reservedDecl.includes("due_at > ${CLOCK}")) {
    findings.push({
      codeFile: "src/store.ts",
      symbol: "RESERVED",
      model: "StoreLifecycle",
      detectedVariant: "claim-expired-reservation",
      detail: "RESERVED must enforce due_at > ${CLOCK} so expired reservations cannot be claimed.",
    });
  }

  const emptyTrashBlock = extractBody(store, "src/store.ts", "method", "emptyTrash");
  if (!emptyTrashBlock.includes("DELETE FROM trash WHERE (body_key, CAST(due_at AS TEXT) || ':' || nonce) IN")) {
    findings.push({
      codeFile: "src/store.ts",
      symbol: "Store.emptyTrash",
      model: "StoreLifecycle",
      detectedVariant: emptyTrashBlock.includes("DELETE FROM trash WHERE (body_key, due_at) IN") ? "due-now-two-empty-trash-race" : "empty-trash-ignores-cas",
      detail: "Store.emptyTrash() must delete trash rows matching (body_key, due_at, nonce).",
    });
  }

  const trashNonceDecl = extractBody(store, "src/store.ts", "const", "TRASH_NONCE");
  const dueNowBlock = extractBody(store, "src/store.ts", "method", "dueNow");
  const writesFreshNonce = trashNonceDecl.includes("randomblob")
    && (dueNowBlock.includes("${TRASH_NONCE}") || dueNowBlock.includes("randomblob"))
    && /ON CONFLICT\s*\(\s*body_key\s*\)\s*DO UPDATE SET[\s\S]*\bnonce\s*=\s*excluded\.nonce\b/.test(dueNowBlock)
    && dueNowBlock.includes("MAX(trash.due_at + 1, excluded.due_at)");
  if (!writesFreshNonce) {
    findings.push({
      codeFile: "src/store.ts",
      symbol: "Store.dueNow",
      model: "StoreLifecycle",
      detectedVariant: "due-now-two-empty-trash-race",
      detail: "Store.dueNow() must advance due_at on already-due conflicts and write a fresh per-write nonce on insert and ON CONFLICT DO UPDATE.",
    });
  }

  const liveTokenDecl = extractBody(store, "src/store.ts", "const", "LIVE_TOKEN");
  const unguarded = ["createShare", "addVersion", "updateFields", "setPublic", "deleteShare", "revokeToken"]
    .filter((m) => !extractBody(store, "src/store.ts", "method", m).includes("${LIVE_TOKEN}"));
  if (!/FROM tokens WHERE id = \? AND revoked_at IS NULL/.test(liveTokenDecl) || unguarded.length > 0) {
    findings.push({
      codeFile: "src/store.ts",
      symbol: unguarded.length ? unguarded.map((m) => `Store.${m}`).join(", ") : "LIVE_TOKEN",
      model: "RevokeAllContainment",
      detectedVariant: "write-skips-token",
      detail: "Every token-authorized Store write must re-check ${LIVE_TOKEN} (the token unrevoked) in its liveness-deciding statement.",
    });
  }

  const notRevokedDecl = extractBody(store, "src/store.ts", "const", "NOT_REVOKED_SINCE");
  const createTokenBody = extractBody(store, "src/store.ts", "method", "createToken");
  if (!/NOT EXISTS \(SELECT 1 FROM revocations WHERE at >= \?\)/.test(notRevokedDecl)
    || !/INSERT INTO tokens \([^)]*\) SELECT [?, ]+ WHERE \$\{NOT_REVOKED_SINCE\}/.test(createTokenBody)
    || !/\.bind\([^)]*,\s*signedInAt\)/.test(createTokenBody)) {
    findings.push({
      codeFile: "src/store.ts",
      symbol: "Store.createToken",
      model: "RevokeAllContainment",
      detectedVariant: "mint-skips-marker",
      detail: "Store.createToken must insert only WHERE ${NOT_REVOKED_SINCE} bound to signedInAt.",
    });
  }

  const eraseShareBody = extractBody(store, "src/store.ts", "method", "eraseShare");
  const eraseOwnFenced = /const own = `SELECT slug FROM shares WHERE slug = \? AND author = \? AND \$\{NOT_REVOKED_SINCE\}`/.test(eraseShareBody);
  const eraseAllStmtsFenced = eraseOwnFenced
    && eraseShareBody.includes("INSERT INTO trash (body_key, size, due_at, nonce) SELECT body_key, MAX(size, ${VERSION_FLOOR}), ${CLOCK}, ${TRASH_NONCE} FROM versions WHERE slug IN (${own})")
    && eraseShareBody.includes("INSERT INTO erase_sweeps (slug, due_at) SELECT slug, ${CLOCK} FROM shares WHERE slug = ? AND author = ? AND ${NOT_REVOKED_SINCE}")
    && eraseShareBody.includes("DELETE FROM versions WHERE slug IN (${own})")
    && eraseShareBody.includes("DELETE FROM share_views WHERE slug IN (${own})")
    && /DELETE FROM shares WHERE slug = \? AND author = \? AND \$\{NOT_REVOKED_SINCE\}/.test(eraseShareBody)
    && /\.bind\(slug,\s*author,\s*signedInAt\)/.test(eraseShareBody);
    if (!eraseAllStmtsFenced) {
    findings.push({
      codeFile: "src/store.ts",
      symbol: "Store.eraseShare",
      model: "RevokeAllContainment",
      detectedVariant: "erase-skips-marker",
      detail: "Store.eraseShare must fence every destructive statement and erase_sweeps insert with ${NOT_REVOKED_SINCE} bound to signedInAt.",
    });
  }

  const eraseBodiesBody = extractBody(store, "src/store.ts", "method", "eraseBodies");
  const delBodiesAt = eraseBodiesBody.indexOf("this.bodies.delete(");
  const delSweepTrashAt = eraseBodiesBody.indexOf("DELETE FROM trash");
  const delSweepAt = eraseBodiesBody.indexOf("DELETE FROM erase_sweeps");
  if (delBodiesAt === -1 || delSweepTrashAt === -1 || delSweepAt === -1 || delBodiesAt > delSweepTrashAt || delSweepTrashAt > delSweepAt) {
    findings.push({
      codeFile: "src/store.ts",
      symbol: "Store.eraseBodies",
      model: "EraseSweepLifecycle",
      detectedVariant: "delete-sweep-before-r2-delete",
      detail: "Store.eraseBodies() must delete R2 objects and trash rows before deleting the erase_sweeps ledger row.",
    });
  }

  const drainSweepsBody = extractBody(store, "src/store.ts", "method", "drainEraseSweeps");
  if (!drainSweepsBody.includes("WHERE due_at <= ${CLOCK}") || !drainSweepsBody.includes("UPDATE erase_sweeps SET due_at = ${CLOCK} + 300000 WHERE slug = ?")) {
    findings.push({
      codeFile: "src/store.ts",
      symbol: "Store.drainEraseSweeps",
      model: "EraseSweepLifecycle",
      detectedVariant: "no-backoff-hol-block",
      detail: "Store.drainEraseSweeps() must back off failing slugs by 300000 ms so later due slugs are not head-of-line blocked.",
    });
  }

  const statements = extractBody(token, "scripts/token.mjs", "function", "revokeTokenStatements");
  const markerStmtAt = statements.indexOf("INSERT INTO revocations");
  const updateStmtAt = statements.indexOf("UPDATE tokens SET revoked_at");
  const sentMarkerAt = token.indexOf("d1(marker, ");
  const sentUpdates = [...token.matchAll(/d1\(`?\$?\{?update\b/g)].map((m) => m.index);
  const clockInMs = token.includes(`const CLOCK = "CAST(unixepoch('subsec') * 1000 AS INTEGER)"`) && statements.includes("VALUES (1, ${CLOCK})");
  if (markerStmtAt === -1 || updateStmtAt === -1 || markerStmtAt > updateStmtAt || sentMarkerAt === -1
    || sentUpdates.length === 0 || sentUpdates.some((at) => at < sentMarkerAt) || !clockInMs) {
    findings.push({
      codeFile: "scripts/token.mjs",
      symbol: "revokeTokenStatements",
      model: "RevokeAllContainment",
      detectedVariant: "marker-after-tokens",
      detail: "revoke-all's Tokens step must record the revocation time before it revokes the tokens.",
    });
  }

  const revokeBlock = extractBody(token, "scripts/token.mjs", "function", "revokeAll");
  const remoteAt = revokeBlock.indexOf(": [[");
  const remoteSteps = remoteAt === -1 ? "" : revokeBlock.slice(remoteAt);
  const sessionsAt = remoteSteps.indexOf('"Access sign-ins"');
  const tokensAt = remoteSteps.indexOf('"Tokens"');
  const ticketAt = remoteSteps.indexOf('"Ticket key"');
  if (sessionsAt === -1 || tokensAt === -1 || ticketAt === -1 || !(sessionsAt < tokensAt && tokensAt < ticketAt)) {
    findings.push({
      codeFile: "scripts/token.mjs",
      symbol: "revokeAll",
      model: "RevokeAllContainment",
      detectedVariant: "sessions-last",
      detail: "revokeAll() must revoke Access sign-ins before Tokens and Ticket key.",
    });
  }

  if (extra?.index) {
    const openFn = extractBody(extra.index, "src/index.ts", "function", "openShareTicket");
    const ticketFn = extractBody(extra.index, "src/index.ts", "function", "serveTicketFile");
    if (!openFn.includes("cfg.allowlist.has(email)") || !openFn.includes("own && !member ? null") || !ticketFn.includes("openShareTicket(")) {
      findings.push({
        codeFile: "src/index.ts",
        symbol: "openShareTicket",
        model: "TicketAccess",
        detectedVariant: "skip-allowlist",
        detail: "openShareTicket() must re-check the Allowlist on every ticket request.",
      });
    }
    if (!ticketFn.includes('sec-fetch-mode') || !ticketFn.includes('"navigate"') || !ticketFn.includes('"document"')) {
      findings.push({
        codeFile: "src/index.ts",
        symbol: "serveTicketFile",
        model: "TicketAccess",
        detectedVariant: "grace-on-subresource",
        detail: "serveTicketFile() expired-ticket grace redirect must require sec-fetch-mode=navigate and sec-fetch-dest=document.",
      });
    }
    const peopleFn = extractBody(extra.index, "src/index.ts", "function", "handlePeople");
    if (!peopleFn.includes("store.eraseShare(cfg.author, slug, signedIn.issuedAt)")) {
      findings.push({
        codeFile: "src/index.ts",
        symbol: "handlePeople",
        model: "RevokeAllContainment",
        detectedVariant: "erase-skips-marker",
        detail: "POST /erase must pass signedIn.issuedAt to store.eraseShare().",
      });
    }
    const rawHeaders = extractBody(extra.index, "src/index.ts", "const", "RAW_HEADERS");
    const siteHeaders = extractBody(extra.index, "src/index.ts", "const", "SITE_HEADERS");
    const printHeaders = extractBody(extra.index, "src/index.ts", "const", "PRINT_HEADERS");
    const serveShareFn = extractBody(extra.index, "src/index.ts", "function", "serveShare");
    if (rawHeaders.includes("allow-modals") || siteHeaders.includes("allow-modals")) {
      findings.push({
        codeFile: "src/index.ts",
        symbol: "RAW_HEADERS / SITE_HEADERS",
        model: "ViewerExport",
        detectedVariant: "modals-on-raw",
        detail: "RAW_HEADERS and SITE_HEADERS must never grant allow-modals.",
      });
    }
    if (
      !printHeaders.includes("sandbox ${SHARE_SANDBOX} allow-modals")
      || printHeaders.includes("allow-same-origin")
      || !printHeaders.includes("frame-ancestors 'none'")
      || !serveShareFn.includes('text(200, withPrintHelper(body), "text/html; charset=utf-8", PRINT_HEADERS)')
      || !serveShareFn.includes('text(200, withPrintHelper(doc, baseHref), "text/html; charset=utf-8", PRINT_HEADERS)')
    ) {
      findings.push({
        codeFile: "src/index.ts",
        symbol: "PRINT_HEADERS / serveShare",
        model: "ViewerExport",
        detectedVariant: "same-origin-share",
        detail: "PRINT_HEADERS must keep opaque sandbox + frame-ancestors 'none' and serveShare must serve both page and site PDF responses directly with PRINT_HEADERS.",
      });
    }
    if (serveShareFn.includes("htmlgate_print")) {
      findings.push({
        codeFile: "src/index.ts",
        symbol: "serveShare",
        model: "ViewerExport",
        detectedVariant: "ticket-in-pdf-url",
        detail: "serveShare must serve Site PDFs directly with <base href> and never redirect to a ticket URL.",
      });
    }
    const scheduledFn = extractBody(extra.index, "src/index.ts", "method", "scheduled");
    if (!scheduledFn.includes("store.drainEraseSweeps()")) {
      findings.push({
        codeFile: "src/index.ts",
        symbol: "scheduled",
        model: "EraseSweepLifecycle",
        detectedVariant: "no-erase-sweeps-ledger",
        detail: "scheduled() must drain persistent erase_sweeps via store.drainEraseSweeps().",
      });
    }
  }

  if (extra?.pages) {
    const sandboxDecl = extractBody(extra.pages, "src/pages.ts", "const", "SHARE_SANDBOX");
    if (!sandboxDecl || sandboxDecl.includes("allow-same-origin")) {
      findings.push({
        codeFile: "src/pages.ts",
        symbol: "SHARE_SANDBOX",
        model: "ViewerExport",
        detectedVariant: "same-origin-share",
        detail: "SHARE_SANDBOX must never include allow-same-origin.",
      });
    }
    if (sandboxDecl.includes("allow-modals")) {
      findings.push({
        codeFile: "src/pages.ts",
        symbol: "SHARE_SANDBOX",
        model: "ViewerExport",
        detectedVariant: "modals-on-raw",
        detail: "SHARE_SANDBOX (used for viewer iframe and /raw) must never include allow-modals.",
      });
    }
  }

  if (extra?.setup) {
    const mainFn = extractBody(extra.setup, "scripts/setup.mjs", "function", "main");
    const ownAt = mainFn.indexOf("checkOwnership(");
    const migAt = mainFn.indexOf('"migrations"');
    const bootstrapAt = mainFn.indexOf("open: Boolean(existingAudience)");
    if (ownAt === -1 || migAt === -1 || ownAt > migAt) {
      findings.push({
        codeFile: "scripts/setup.mjs",
        symbol: "main",
        model: "SetupOwnership",
        detectedVariant: "migrate-foreign-worker",
        detail: "setup.mjs must verify checkOwnership() before running D1 migrations.",
      });
    }
    if (bootstrapAt === -1) {
      findings.push({
        codeFile: "scripts/setup.mjs",
        symbol: "main",
        model: "SetupOwnership",
        detectedVariant: "open-before-access",
        detail: "setup.mjs must deploy bootstrap Worker closed (open: Boolean(existingAudience)) before Access binding.",
      });
    }
  }

  if (extra?.api) {
    const handleApiBody = extractBody(extra.api, "src/api.ts", "function", "handleApi");
    const apiSf = ts.createSourceFile("src/api.ts", handleApiBody, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    let hasEmptyTrashFinally = false;
    let recheckBranch = "";
    const visitApi = (node: ts.Node) => {
      if (ts.isTryStatement(node) && node.finallyBlock && node.tryBlock.getText(apiSf).includes("route(")
        && /ctx\.waitUntil\(\s*store\.emptyTrash\(\)/.test(node.finallyBlock.getText(apiSf))) {
        hasEmptyTrashFinally = true;
      }
      if (ts.isIfStatement(node) && /^state\.phase\s*===\s*"post_write_token_recheck"$/.test(node.expression.getText(apiSf))) {
        recheckBranch = node.thenStatement.getText(apiSf);
      }
      ts.forEachChild(node, visitApi);
    };
    visitApi(apiSf);
    if (!hasEmptyTrashFinally) {
      findings.push({
        codeFile: "src/api.ts",
        symbol: "handleApi",
        model: "ApiWriteLifecycle",
        detectedVariant: "skip-empty-trash-on-throw",
        detail: "handleApi() must schedule store.emptyTrash() in a finally block around route().",
      });
    }
    if (!recheckBranch.includes("store.tokenLive(token.id)")
      || !/state\s*=\s*transitionApiWrite\(state,\s*\{\s*type:\s*"write_limit_checked"/.test(handleApiBody)
      || !/state\s*=\s*transitionApiWrite\(state,\s*\{\s*type:\s*"route_completed"/.test(handleApiBody)) {
      findings.push({
        codeFile: "src/api.ts",
        symbol: "handleApi",
        model: "ApiWriteLifecycle",
        detectedVariant: "skip-recheck-on-429",
        detail: "handleApi() must advance the reducer for both write-limit and route outcomes and run tokenLive in the resulting recheck phase.",
      });
    } else if (!/state\s*=\s*transitionApiWrite\(state,\s*\{\s*type:\s*"token_rechecked",\s*live\s*\}/.test(recheckBranch)) {
      findings.push({
        codeFile: "src/api.ts",
        symbol: "handleApi",
        model: "ApiWriteLifecycle",
        detectedVariant: "fail-open-on-recheck-error",
        detail: "handleApi() must pass the observed token liveness to the reducer and use its resulting decision.",
      });
    }
  }

  if (extra?.inventory) {
    const list = extractBody(extra.inventory, "scripts/storage-inventory.mjs", "function", "listRemoteR2Objects");
    if (!list.includes('typeof info?.is_truncated !== "boolean"') || !list.includes("if (!info.is_truncated) return objects;")) {
      findings.push({
        codeFile: "scripts/storage-inventory.mjs",
        symbol: "listRemoteR2Objects",
        model: "InventoryPagination",
        detectedVariant: "finish-incomplete-page",
        detail: "Remote inventory must report results only after a confirmed terminal page.",
      });
    }
    if (!list.includes("cursors.has(next)") || !list.includes("cursors.add(next)")) {
      findings.push({
        codeFile: "scripts/storage-inventory.mjs",
        symbol: "listRemoteR2Objects",
        model: "InventoryPagination",
        detectedVariant: "follow-repeated-cursor",
        detail: "Remote inventory must detect cursors repeated anywhere in the current listing.",
      });
    }
  }

  if (extra?.zip) {
    const verifyBytesBody = extractBody(extra.zip, "src/zip.ts", "function", "verifyBytes");
    const siteErrAt = verifyBytesBody.indexOf("if (err instanceof SiteError) throw err;");
    const catchAbortedAt = verifyBytesBody.indexOf("if (isZipBatchAborted(batch)) return;", siteErrAt === -1 ? 0 : siteErrAt);
    const catchIdx = verifyBytesBody.indexOf("} catch (err)");
    const abortedBeforeSiteErr = catchIdx !== -1 && siteErrAt !== -1 && verifyBytesBody.slice(catchIdx, siteErrAt).includes("isZipBatchAborted(");
    if (siteErrAt === -1 || catchAbortedAt === -1 || abortedBeforeSiteErr) {
      findings.push({
        codeFile: "src/zip.ts",
        symbol: "verifyBytes",
        model: "ZipInflateAbort",
        detectedVariant: "swallow-error-on-abort",
        detail: "verifyBytes() must rethrow SiteError before checking isZipBatchAborted(batch).",
      });
    }
    const finallyIdx = verifyBytesBody.indexOf("} finally {");
    const finallyBlock = finallyIdx === -1 ? "" : verifyBytesBody.slice(finallyIdx);
    if (!finallyBlock.includes("releaseZipReader(batch, reader)") || !finallyBlock.includes("reader.releaseLock()")) {
      findings.push({
        codeFile: "src/zip.ts",
        symbol: "verifyBytes",
        model: "ZipInflateAbort",
        detectedVariant: "forget-release-lock",
        detail: "verifyBytes() finally must call releaseZipReader(batch, reader) and reader.releaseLock().",
      });
    }
    if ((verifyBytesBody.match(/abortZipBatch\(/g) ?? []).length < 3) {
      findings.push({
        codeFile: "src/zip.ts",
        symbol: "verifyBytes",
        model: "ZipInflateAbort",
        detectedVariant: "no-sibling-cancel",
        detail: "verifyBytes() must call abortZipBatch() on oversize, inflate, and checksum/size errors.",
      });
    }
  }

  if (extra?.stateMachines) {
    const apiTable = extractBody(extra.stateMachines, "src/state-machines.ts", "const", "API_WRITE_TRANSITIONS");
    const apiFn = extractBody(extra.stateMachines, "src/state-machines.ts", "function", "transitionApiWrite");
    const zipAbortFn = extractBody(extra.stateMachines, "src/state-machines.ts", "function", "abortZipBatch");
    const sweepTable = extractBody(extra.stateMachines, "src/state-machines.ts", "const", "ERASE_SWEEP_TRANSITIONS");
    if (
      !apiTable.includes("post_write_token_recheck")
      || !apiFn.includes("fail_503_recheck_busy")
      || !apiFn.includes("fail_401_revoked")
    ) {
      findings.push({
        codeFile: "src/state-machines.ts",
        symbol: "transitionApiWrite",
        model: "ApiWriteLifecycle",
        detectedVariant: "fail-open-on-recheck-error",
        detail: "ApiWriteLifecycle transition table and reducer must enforce fail-closed 503/401 recheck outcomes.",
      });
    }
    if (!zipAbortFn.includes("cancelReader(reader)")) {
      findings.push({
        codeFile: "src/state-machines.ts",
        symbol: "abortZipBatch",
        model: "ZipInflateAbort",
        detectedVariant: "no-sibling-cancel",
        detail: "abortZipBatch() must invoke cancelReader() for all active batch readers.",
      });
    }
    if (!sweepTable.includes('"backed_off"') || !sweepTable.includes('"absent"')) {
      findings.push({
        codeFile: "src/state-machines.ts",
        symbol: "ERASE_SWEEP_TRANSITIONS",
        model: "EraseSweepLifecycle",
        detectedVariant: "no-backoff-hol-block",
        detail: "ERASE_SWEEP_TRANSITIONS must model backed_off and absent transitions.",
      });
    }
    const settingsTable = extractBody(extra.stateMachines, "src/state-machines.ts", "const", "SHARE_SETTINGS_TRANSITIONS");
    const decideSettingsFn = extractBody(extra.stateMachines, "src/state-machines.ts", "function", "decideShareSettingsOutcome");
    const decideSettingsBody = decideSettingsFn.slice(decideSettingsFn.indexOf("{"));
    if (
      !settingsTable.includes('"conflicted"')
      || !settingsTable.includes('"stale"')
      || !decideSettingsFn
      || decideSettingsBody.indexOf("revocationsFound > 0") === -1
      || decideSettingsBody.indexOf("existingFound") === -1
      || decideSettingsBody.indexOf("revocationsFound > 0") > decideSettingsBody.indexOf("existingFound")
    ) {
      findings.push({
        codeFile: "src/state-machines.ts",
        symbol: "decideShareSettingsOutcome",
        model: "ShareSettingsConcurrency",
        detectedVariant: "conflict-before-stale",
        detail: "decideShareSettingsOutcome() must evaluate revocationsFound > 0 before existingFound.",
      });
    }
  }

  const updateSettingsAtomicFn = extractBody(store, "src/store.ts", "method", "updateSettingsAtomic");
  const updateSettingsStmtFn = extractBody(store, "src/store.ts", "method", "updateSettingsStatement");
  if (!updateSettingsAtomicFn.includes("? -1") || !updateSettingsStmtFn.includes("AND changed_at = ?")) {
    findings.push({
      codeFile: "src/store.ts",
      symbol: "Store.updateSettingsAtomic",
      model: "ShareSettingsConcurrency",
      detectedVariant: !updateSettingsAtomicFn.includes("? -1") ? "allow-access-without-revision" : "skip-revision-check",
      detail: "Store.updateSettingsAtomic() must fail closed (-1) for access edits without expectedRevision and enforce changed_at = ?.",
    });
  }
  if (!updateSettingsStmtFn.includes("changed_at = MAX(?, changed_at + 1)")) {
    findings.push({
      codeFile: "src/store.ts",
      symbol: "Store.updateSettingsStatement",
      model: "ShareSettingsConcurrency",
      detectedVariant: "non-monotonic-revision",
      detail: "Store.updateSettingsStatement() must advance changed_at monotonically via MAX(?, changed_at + 1).",
    });
  }
  if (!updateSettingsAtomicFn.includes("decideShareSettingsOutcome")) {
    findings.push({
      codeFile: "src/store.ts",
      symbol: "Store.updateSettingsAtomic",
      model: "ShareSettingsConcurrency",
      detectedVariant: "conflict-before-stale",
      detail: "Store.updateSettingsAtomic() must resolve outcomes via decideShareSettingsOutcome().",
    });
  }

  if (extra?.uiApi) {
    const handleUiApiFn = extractBody(extra.uiApi, "src/ui-api.ts", "function", "handleUiApi");
    if (!handleUiApiFn.includes("expectedRevision === undefined")) {
      findings.push({
        codeFile: "src/ui-api.ts",
        symbol: "handleUiApi",
        model: "ShareSettingsConcurrency",
        detectedVariant: "allow-access-without-revision",
        detail: "handleUiApi() must reject access edits lacking expectedRevision with 400.",
      });
    }
    if (!handleUiApiFn.includes("!Number.isFinite(issuedAt) || issuedAt <= 0")) {
      findings.push({
        codeFile: "src/ui-api.ts",
        symbol: "handleUiApi",
        model: "ShareSettingsConcurrency",
        detectedVariant: "skip-revocation-fence",
        detail: "handleUiApi() must reject non-finite or non-positive issuedAt on PATCH.",
      });
    }
  }

  if (extra?.shareSettings) {
    const serveSettingsFn = extractBody(extra.shareSettings, "src/share-settings.ts", "function", "serveShareSettings");
    if (!serveSettingsFn.includes("!Number.isFinite(issuedAt) || issuedAt <= 0")) {
      findings.push({
        codeFile: "src/share-settings.ts",
        symbol: "serveShareSettings",
        model: "ShareSettingsConcurrency",
        detectedVariant: "skip-revocation-fence",
        detail: "serveShareSettings() must reject non-finite or non-positive issuedAt on POST.",
      });
    }
  }

  const checkBlobsBlock = extractBody(store, "src/store.ts", "method", "checkBlobs");
  const effectiveScopeBlock = extractBody(store, "src/store.ts", "function", "effectiveScopePredicate");
  const blobScopeBlock = extractBody(store, "src/store.ts", "function", "blobScopeKey");
  const checkBlobsScoped = /scopeKey\s*!==\s*null\s*\?\s*this\.db\.prepare/.test(checkBlobsBlock)
    && checkBlobsBlock.includes("effectiveScopePredicate(token")
    && checkBlobsBlock.includes('AND ${scope.sql} AND ${live("d.")}')
    && checkBlobsBlock.includes("g.author = ? AND g.scope_key = ?")
    && checkBlobsBlock.includes(".bind(requested, author, ...scope.args, author, scopeKey)")
    && effectiveScopeBlock.includes("created_by_token_id = ?")
    && effectiveScopeBlock.includes("slug = ?")
    && blobScopeBlock.includes('token.role === "full" && token.shareSlug === null && !token.ownerTokenOnly');
  if (!checkBlobsScoped) {
    findings.push({
      codeFile: "src/store.ts",
      symbol: "Store.checkBlobs",
      model: "CasBlobLifecycle",
      detectedVariant: "cross-scope-blob-oracle",
      detail: "Store.checkBlobs() must scope publisher, slug_writer, and slug-narrowed tokens strictly to their own live version_blobs and matching blob_grants.",
    });
  }
  const casLiveBlock = extractBody(store, "src/store.ts", "method", "casLiveBlobCheck");
  const blobLeaseDecl = extractBody(store, "src/store.ts", "const", "BLOB_LEASE");
  if (!casLiveBlock.includes("${BLOB_LEASE}") || !blobLeaseDecl.includes("${CLOCK}")) {
    findings.push({
      codeFile: "src/store.ts",
      symbol: "Store.casLiveBlobCheck",
      model: "CasBlobLifecycle",
      detectedVariant: "claim-expired-blob",
      detail: "Store.casLiveBlobCheck() must check ref_count > 0 or unexpired BLOB_LEASE.",
    });
  }
  const casPruneBlock = extractBody(store, "src/store.ts", "method", "casPruneVersionStatements");
  if (!casPruneBlock.includes("ref_count <= 0") || !casPruneBlock.includes("FROM version_blobs vb")) {
    findings.push({
      codeFile: "src/store.ts",
      symbol: "Store.casPruneVersionStatements",
      model: "CasBlobLifecycle",
      detectedVariant: "decrement-deletes-inflight-lease",
      detail: "Store.casPruneVersionStatements() must fence zero-ref blob deletion to pruned version_blobs.",
    });
  }
  const insertShareBlock = extractBody(store, "src/store.ts", "method", "insertShareStatement");
  if (!insertShareBlock.includes("0, ?, 1")) {
    findings.push({
      codeFile: "src/store.ts",
      symbol: "Store.insertShareStatement",
      model: "CasBlobLifecycle",
      detectedVariant: "clone-inherits-public",
      detail: "Store.insertShareStatement() must always initialize newly created/cloned Shares as public = 0.",
    });
  }

  if (extra?.cliFiles) {
    const readCasFn = extractBody(extra.cliFiles, "packages/cli/src/files.ts", "function", "readVerifiedCasBlob");
    if (
      !readCasFn.includes("data.byteLength !== ref.size || actualSha !== ref.sha256")
      || !readCasFn.includes('"file_changed"')
    ) {
      findings.push({
        codeFile: "packages/cli/src/files.ts",
        symbol: "readVerifiedCasBlob",
        model: "CasUploadNegotiation",
        detectedVariant: "skip-toctou-digest-check",
        detail: "readVerifiedCasBlob() must reject any TOCTOU size or SHA-256 mismatch with file_changed.",
      });
    }
  }

  if (extra?.cliApi) {
    const prepareCasFn = extractBody(extra.cliApi, "packages/cli/src/api.ts", "method", "prepareCasManifest");
    const verifyAt = prepareCasFn.indexOf("readVerifiedCasBlob(ref)");
    const putAt = prepareCasFn.indexOf("`/api/shares/blobs/${hash}`");
    if (verifyAt === -1 || putAt === -1 || verifyAt > putAt || !prepareCasFn.includes("zipCasRefs(")) {
      findings.push({
        codeFile: "packages/cli/src/api.ts",
        symbol: "InstanceApi.prepareCasManifest",
        model: "CasUploadNegotiation",
        detectedVariant: "publish-with-missing-blob",
        detail: "prepareCasManifest() must verify each blob via readVerifiedCasBlob before PUT and fall back through zipCasRefs().",
      });
    }
  }

  if (extra?.index) {
    const readCachedFn = extractBody(extra.index, "src/index.ts", "function", "readCachedBody");
    const gateOk = readCachedFn.includes("cfg.bodyCacheEnabled === true");
    const shareAuthPos = callStartsInBody(extra.index, "src/index.ts", "function", "serveShare", "store.viewableVersion")[0] ?? -1;
    const shareCachePos = callStartsInBody(extra.index, "src/index.ts", "function", "serveShare", "readCachedBody")[0] ?? -1;
    const shareAuthBeforeCache = shareAuthPos !== -1 && shareCachePos !== -1 && shareAuthPos < shareCachePos;
    const siteAuthPos = callStartsInBody(extra.index, "src/index.ts", "function", "serveSiteFile", "store.siteFile")[0] ?? -1;
    const siteCachePos = callStartsInBody(extra.index, "src/index.ts", "function", "serveSiteFile", "readCachedBody")[0] ?? -1;
    const siteAuthBeforeCache = siteAuthPos !== -1 && siteCachePos !== -1 && siteAuthPos < siteCachePos;
    const ticketAuthPos = callStartsInBody(extra.index, "src/index.ts", "function", "serveTicketRaw", "store.viewableVersion")[0] ?? -1;
    const ticketCachePos = callStartsInBody(extra.index, "src/index.ts", "function", "serveTicketRaw", "readCachedBody")[0] ?? -1;
    const ticketAuthBeforeCache = ticketAuthPos !== -1 && ticketCachePos !== -1 && ticketAuthPos < ticketCachePos;
    if (!gateOk || !shareAuthBeforeCache || !siteAuthBeforeCache || !ticketAuthBeforeCache) {
      findings.push({
        codeFile: "src/index.ts",
        symbol: "readCachedBody",
        model: "BodyCacheLifecycle",
        detectedVariant: "cache-before-auth",
        detail: "readCachedBody() must stay gated on cfg.bodyCacheEnabled === true and run only after auth/liveness checks.",
      });
    }
    if (
      callStartsInBody(extra.index, "src/index.ts", "function", "handlePeople", "purgeShareCache").length === 0
      || callStartsInBody(extra.index, "src/index.ts", "method", "scheduled", "purgeShareCache").length === 0
    ) {
      findings.push({
        codeFile: "src/index.ts",
        symbol: "purgeShareCache",
        model: "BodyCacheLifecycle",
        detectedVariant: "serve-stale-after-erase",
        detail: "src/index.ts must purge BodyCache via live call expressions on share erase and expiration.",
      });
    }
  }

  return findings;
}

export function detectCodeDeviations(root = ROOT): ConformanceFinding[] {
  const store = readFileSync(join(root, "src/store.ts"), "utf8");
  const token = readFileSync(join(root, "scripts/token.mjs"), "utf8");
  const index = readFileSync(join(root, "src/index.ts"), "utf8");
  const pages = readFileSync(join(root, "src/pages.ts"), "utf8");
  const setup = readFileSync(join(root, "scripts/setup.mjs"), "utf8");
  const api = readFileSync(join(root, "src/api.ts"), "utf8");
  const zip = readFileSync(join(root, "src/zip.ts"), "utf8");
  const stateMachines = readFileSync(join(root, "src/state-machines.ts"), "utf8");
  const uiApi = readFileSync(join(root, "src/ui-api.ts"), "utf8");
  const shareSettings = readFileSync(join(root, "src/share-settings.ts"), "utf8");
  const inventory = readFileSync(join(root, "scripts/storage-inventory.mjs"), "utf8");
  const cliFiles = readFileSync(join(root, "packages/cli/src/files.ts"), "utf8");
  const cliApi = readFileSync(join(root, "packages/cli/src/api.ts"), "utf8");
  const cache = readFileSync(join(root, "src/cache.ts"), "utf8");
  return detectCodeDeviationsFromSource(store, token, { index, pages, setup, api, zip, stateMachines, uiApi, shareSettings, inventory, cliFiles, cliApi, cache });
}

export function formatResult(r: CheckResult): string {
  if (r.ok) {
    return `PASS  ${r.model} (${r.variant}): ${r.statesExplored} distinct states, ${r.transitionsExplored} generated, 0 invariant violations.`;
  }
  const v = r.violation!;
  const steps = v.trace.slice(0, 12).map((step, i) => `  ${i + 1}. ${step}`).join("\n");
  return `FAIL  ${r.model} (${r.variant}) violated ${v.invariant} (${r.statesExplored} states):\n  ${v.reason}\n${steps}`;
}

export function runFormalVerification(root = ROOT, { replayBugs = false } = {}) {
  const deviations = detectCodeDeviations(root);
  const results: CheckResult[] = [];
  if (deviations.length > 0) {
    for (const d of deviations) {
      results.push(checkTlaModel(d.model, d.detectedVariant, root));
    }
    return { ok: false, deviations, results, replayResults: [] as CheckResult[] };
  }

  for (const m of ALL_MODELS) results.push(checkTlaModel(m, "none", root));
  const replayResults: CheckResult[] = [];
  if (replayBugs) {
    for (const entry of ALL_BUG_REPLAYS) {
      replayResults.push(checkTlaModel(entry.model, entry.bug, root));
    }
  }
  const ok = results.every((r) => r.ok)
    && replayResults.every((r, idx) => !r.ok && r.violation?.invariant === ALL_BUG_REPLAYS[idx]!.expectedInvariant);
  return { ok, deviations, results, replayResults };
}

export const ALL_TLA_TS_MODELS: readonly string[] = [
  "ShareSettingsClient.tla.ts",
  "BoardRequest.tla.ts",
  "BodyCacheLifecycle.tla.ts",
  "CasUploadNegotiation.tla.ts",
];

function runTlaTsChecks(root = ROOT): { ok: boolean; results: { file: string; ok: boolean; summary: string }[] } {
  const tlaBin = join(root, "node_modules", ".bin", "tla");
  const dir = join(root, "formal", "tla-ts");
  const results: { file: string; ok: boolean; summary: string }[] = [];
  for (const file of ALL_TLA_TS_MODELS) {
    const full = join(dir, file);
    try {
      const stdout = execFileSync(tlaBin, ["-workers", "1", full], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30_000 });
      const stats = /(\d+)\s+states generated,\s+(\d+)\s+distinct states found/.exec(stdout);
      const passed = stdout.includes("Model checking completed. No error has been found.");
      results.push({
        file,
        ok: passed,
        summary: passed
          ? `${stats?.[2] ?? "?"} distinct states, ${stats?.[1] ?? "?"} generated, 0 invariant violations.`
          : stdout.trim().split("\n").slice(-3).join(" | "),
      });
    } catch (err: unknown) {
      const e = err as { stdout?: string; stderr?: string; message?: string };
      results.push({
        file,
        ok: false,
        summary: (`${e.stdout ?? ""}\n${e.stderr ?? ""}`).trim().split("\n").slice(0, 8).join(" | ") || e.message || "tla-ts failed",
      });
    }
  }
  return { ok: results.every((r) => r.ok), results };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const replayBugs = process.argv.includes("--replay-bugs");
  const { ok, deviations, results, replayResults } = runFormalVerification(ROOT, { replayBugs });
  if (deviations.length) {
    console.error("Code-to-model conformance failed:");
    for (const d of deviations) console.error(`  - ${d.codeFile} (${d.symbol}): ${d.detail}`);
  }
  for (const r of results) console.log(formatResult(r));
  if (replayBugs) {
    console.log(`\nBug replays via everystate (${replayResults.length} variants; every replay MUST FAIL on its expected invariant):`);
    for (let i = 0; i < replayResults.length; i++) {
      const r = replayResults[i]!;
      const exp = ALL_BUG_REPLAYS[i]!.expectedInvariant;
      const caught = !r.ok && r.violation?.invariant === exp;
      console.log(`${caught ? "CAUGHT" : "MISSED"} ${r.model}/${r.variant} -> ${r.violation?.invariant ?? "no violation"} (expected ${exp}, ${r.violation?.trace.length ?? 0} states)`);
    }
  }
  const tlaTs = runTlaTsChecks(ROOT);
  console.log(`\ntla-ts executable TypeScript models (${tlaTs.results.length} files):`);
  for (const r of tlaTs.results) {
    console.log(`${r.ok ? "PASS " : "FAIL "} tla-ts/${r.file}: ${r.summary}`);
  }
  process.exit(ok && tlaTs.ok ? 0 : 1);
}
