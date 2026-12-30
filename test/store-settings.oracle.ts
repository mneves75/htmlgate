/*
 * This oracle owns Share settings validation, audience access enforcement,
 * visibility/timestamp invariants, and Author board querying, checked on
 * `parseSettings`, `readShareSettingsForm`, `Store.updateSettings`,
 * `Store.getSettings`, `Store.viewableVersion`, and `Store.uiSharesPage`. It
 * owns `src/api.ts#parseSettings`, `src/share-settings.ts#readShareSettingsForm`,
 * `src/store.ts#Store.updateSettings`, `src/store.ts#Store.getSettings`,
 * `src/store.ts#Store.viewableVersion`, and `src/store.ts#Store.uiSharesPage`.
 *
 * ```ts
 * parseSettings({ emails: ["alice@example.com\u202e"] }) // → throws 400 invalid_arg
 * parseSettings({ visibility: undefined }) // → throws 400 invalid_arg
 * readShareSettingsForm(deeplyNestedTagsFormReq) // → 400
 * store.updateSettings(author, slug, { visibility: "gated" }, auth, now)
 *   // → changes visibility immediately without advancing updated_at
 * store.uiSharesPage(author, { ...q, q: "{", page: 0 })
 *   // → clamps page to 1; never matches raw JSON braces on untagged Shares
 * ```
 *
 * Searching `Store.uiSharesPage` for `"{"` previously matched every untagged
 * Share because SQL ran `LIKE` against the raw JSON column `"{}"`, while
 * searching for `'say "hi"'` missed a Share whose tag held `say "hi"` because
 * JSON stores `\"`. Meanwhile, `updateSettings({ visibility })` bumped
 * `updated_at` even though `setPublic` and `DESIGN.md:218` keep `updated_at`
 * unchanged on visibility-only edits, `parseSettings` accepted Unicode Bidi
 * controls (`\u202e`) and `{ visibility: undefined }`, and
 * `readShareSettingsForm` skipped `checkJsonShape` depth limits.
 *
 * Four moving parts govern this surface: the settings parser (ASCII-only email
 * folding, Unicode `Cc`/`Cf` rejection, non-empty defined fields, bounded JSON
 * shape), the Share audience state (`private`, `restricted`, `gated`, `public`
 * plus `recipient_emails` and `tags`), the timestamp split (`updated_at` moves
 * on content/tag edits, not visibility/recipient-only edits), and the board
 * query filter/pagination engine.
 *
 * For every valid settings update, `parseSettings` never throws, lowercases
 * only ASCII `A`–`Z` after trimming spaces/tabs, deduplicates emails, rejects
 * Unicode `Cc`/`Cf` controls and undefined-only objects, and
 * `readShareSettingsForm` enforces JSON shape limits (`AGENTS.md:29`,
 * `CHANGELOG.md:110`). For every sequence of visibility changes, recipient
 * updates, tag edits, and deletions, `viewableVersion` grants access iff the
 * Share is live and matches current visibility rules, omitted fields stay
 * preserved, setting `public` clears `recipient_emails`, visibility-only edits
 * preserve `updated_at`, and identical updates are idempotent (`README.md:102-111,154`,
 * `DESIGN.md:218`). For every board query, `uiSharesPage` clamps `page` to
 * `>= 1`, excludes expired/deleted/other-Author Shares, matches `q` against
 * decoded title, slug, token name, and tag keys/values without raw JSON syntax
 * false positives, and returns exact counts (`CHANGELOG.md:10`, `DESIGN.md:213-218`;
 * Decision by Marcus Neves (GitHub mneves75), 2026-12-04: clamp `page <= 0` to `1`).
 *
 * The model maintains a plain in-memory map of Shares and evaluates every read,
 * access check, and board search directly in JavaScript against the real
 * SQLite-backed `Store`.
 *
 * Limit: HTTP transport authentication (`Cf-Access-Jwt-Assertion`) and CSRF
 * headers are tested in `test/ui-app.test.ts` and `test/share-settings-ui.test.ts`;
 * this oracle models `Store` and settings parsing directly.
 */
import * as fc from "fast-check";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { foldEmail } from "../src/email";
import { HttpError } from "../src/http";
import { parseSettings } from "../src/api";
import { readShareSettingsForm, type ShareSettings } from "../src/share-settings";
import { Store } from "../src/store";
import type { ShareVisibility } from "../src/share-visibility";
import { fakeEnv } from "./fake-env";

type SettingsParseCase =
  | { kind: "valid-emails"; emails: ReadonlyArray<string>; visibility: ShareVisibility }
  | { kind: "bidi-email"; charCode: number }
  | { kind: "undefined-only" }
  | { kind: "deep-form-json"; depth: number };

const parseArb: fc.Arbitrary<SettingsParseCase> = fc.oneof(
  fc.record({
    kind: fc.constant<"valid-emails">("valid-emails"),
    visibility: fc.constantFrom<ShareVisibility>("private", "restricted", "gated", "public"),
    emails: fc.array(
      fc.constantFrom(
        "Alice@Example.COM",
        "  alice@example.com\t",
        "Bob+Tag@Example.org",
        "Al\u212aice@Example.com",
      ),
      { minLength: 0, maxLength: 4 },
    ),
  }),
  fc.record({
    kind: fc.constant<"bidi-email">("bidi-email"),
    charCode: fc.constantFrom(0x0085, 0x009b, 0x202a, 0x202e, 0x2066, 0x2069),
  }),
  fc.record({ kind: fc.constant<"undefined-only">("undefined-only") }),
  fc.record({
    kind: fc.constant<"deep-form-json">("deep-form-json"),
    depth: fc.integer({ min: 10, max: 40 }),
  }),
);

// Law 1: Settings parsing, ASCII-only email folding, Unicode Cc/Cf rejection, undefined-only rejection, and form JSON depth bounds.
oracleProperty({
  id: "settings-validation-and-form-bounds",
  owns: ["src/api.ts#parseSettings", "src/share-settings.ts#readShareSettingsForm"],
  law: {
    statement: "For every settings payload, parseSettings folds only ASCII A-Z after trimming spaces/tabs, deduplicates emails, rejects Unicode Cc/Cf controls and undefined-only objects, and readShareSettingsForm rejects deeply nested JSON (> 8 levels) with 400.",
    authority: "AGENTS.md:29, CHANGELOG.md:110, src/api.ts:326-350.",
    limits: "Form body size cap (> 102,400 bytes) is covered by test/share-settings-ui.test.ts.",
  },
  histories: {
    arbitrary: parseArb,
    states: ["valid-ascii-fold", "bidi-rejected", "undefined-only-rejected", "deep-form-rejected"],
    runs: 60,
    fixedSeeds: [42],
    constructed: [
      {
        name: "ascii-fold-dedup",
        enters: ["valid-ascii-fold"],
        build: (): SettingsParseCase => ({
          kind: "valid-emails",
          visibility: "restricted",
          emails: ["Alice@Example.COM", "  alice@example.com\t", "Al\u212aice@Example.com"],
        }),
      },
      {
        name: "rlo-bidi-email",
        enters: ["bidi-rejected"],
        build: (): SettingsParseCase => ({ kind: "bidi-email", charCode: 0x202e }),
      },
      {
        name: "undefined-visibility-key",
        enters: ["undefined-only-rejected"],
        build: (): SettingsParseCase => ({ kind: "undefined-only" }),
      },
      {
        name: "deep-nested-form-tags",
        enters: ["deep-form-rejected"],
        build: (): SettingsParseCase => ({ kind: "deep-form-json", depth: 20 }),
      },
    ],
  },
  model: (plan) => {
    if (plan.kind === "valid-emails") {
      const seen = new Set<string>();
      for (const raw of plan.emails) {
        seen.add(raw.replace(/^[ \t]+|[ \t]+$/g, "").replace(/[A-Z]/g, (c) => c.toLowerCase()));
      }
      return { outcome: "ok", visibility: plan.visibility, emails: [...seen] };
    }
    return { outcome: "rejected-400" };
  },
  driver: async (plan, observe) => {
    if (plan.kind === "valid-emails") {
      observe("reach", "valid-ascii-fold");
      try {
        const parsed = parseSettings({ visibility: plan.visibility, emails: [...plan.emails] });
        observe("result", { outcome: "ok", visibility: parsed.visibility, emails: parsed.emails });
      } catch (err) {
        observe("result", { outcome: err instanceof HttpError ? `err-${err.status}` : String(err) });
      }
      return;
    }
    if (plan.kind === "bidi-email") {
      observe("reach", "bidi-rejected");
      try {
        parseSettings({ emails: [`alice@example.com${String.fromCharCode(plan.charCode)}`] });
        observe("result", { outcome: "ACCEPTED" });
      } catch (err) {
        observe("result", { outcome: err instanceof HttpError && err.status === 400 ? "rejected-400" : String(err) });
      }
      return;
    }
    if (plan.kind === "undefined-only") {
      observe("reach", "undefined-only-rejected");
      try {
        const r = parseSettings({ visibility: undefined });
        observe("result", { outcome: `ACCEPTED:${JSON.stringify(r)}` });
      } catch (err) {
        observe("result", { outcome: err instanceof HttpError && err.status === 400 ? "rejected-400" : String(err) });
      }
      return;
    }
    observe("reach", "deep-form-rejected");
    const nested = '{"a":'.repeat(plan.depth) + "1" + "}".repeat(plan.depth);
    const req = new Request("https://app.example.com/shares/aaaaaaaaaaaa/settings", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: `visibility=gated&emails=&tags=${encodeURIComponent(nested)}&revision=1`,
    });
    const res = await readShareSettingsForm(req);
    observe("result", { outcome: res === 400 ? "rejected-400" : "ACCEPTED" });
  },
  check: (_plan, observations, expected) => {
    const result = observations.find((o) => o.checkpoint === "result")?.value;
    return differs("result", "settings-validation", result, expected) ?? pass;
  },
  calibrations: [
    {
      name: "rejects-accepted-bidi",
      law: "settings-validation",
      history: { constructed: "rlo-bidi-email" },
      corrupt: (trace) => trace.map((o) => (o.checkpoint === "result" ? { ...o, value: { outcome: "ACCEPTED" } } : o)),
    },
  ],
});

type AudienceOp =
  | { op: "set-vis"; visibility: ShareVisibility }
  | { op: "set-emails"; emails: ReadonlyArray<string> }
  | { op: "set-tags"; tags: ReadonlyArray<readonly [string, string]> }
  | { op: "set-all"; visibility: ShareVisibility; emails: ReadonlyArray<string>; tags: ReadonlyArray<readonly [string, string]> };

type AudienceHistory = {
  ops: ReadonlyArray<AudienceOp>;
};

const emailPool = fc.constantFrom("alice@example.com", "bob@example.com");
const tagPairPool = fc.tuple(
  fc.constantFrom("env", "note", "team"),
  fc.constantFrom("prod", 'say "hi" \\ test', "design", ""),
);

const audienceArb: fc.Arbitrary<AudienceHistory> = fc.record({
  ops: fc.array(
    fc.oneof(
      fc.record({ op: fc.constant<"set-vis">("set-vis"), visibility: fc.constantFrom<ShareVisibility>("private", "restricted", "gated", "public") }),
      fc.record({ op: fc.constant<"set-emails">("set-emails"), emails: fc.array(emailPool, { minLength: 0, maxLength: 2 }) }),
      fc.record({ op: fc.constant<"set-tags">("set-tags"), tags: fc.array(tagPairPool, { minLength: 0, maxLength: 2 }) }),
      fc.record({
        op: fc.constant<"set-all">("set-all"),
        visibility: fc.constantFrom<ShareVisibility>("private", "restricted", "gated", "public"),
        emails: fc.array(emailPool, { minLength: 0, maxLength: 2 }),
        tags: fc.array(tagPairPool, { minLength: 0, maxLength: 2 }),
      }),
    ),
    { minLength: 1, maxLength: 5 },
  ),
});

function toTagObj(pairs: ReadonlyArray<readonly [string, string]>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of pairs) out[k] = v;
  return out;
}

function dedup(xs: ReadonlyArray<string>): string[] {
  return [...new Set(xs)];
}

// Law 2: Stateful audience transitions, omitted-field preservation, public reset, updated_at invariance on visibility-only edits, and idempotence.
oracleProperty({
  id: "store-audience-lifecycle-and-timestamps",
  owns: ["src/store.ts#Store.updateSettings", "src/store.ts#Store.getSettings", "src/store.ts#Store.viewableVersion"],
  law: {
    statement: "For every sequence of settings updates, viewableVersion enforces the active visibility immediately, omitted fields stay preserved, public clears recipient_emails, visibility-only updates preserve updated_at, and repeating the last update is idempotent.",
    authority: "README.md:102-111,154, DESIGN.md:218.",
    limits: "Single live Share under a non-revoked Author sign-in; revocation races are verified separately in TLA+ and test/ui-app.test.ts.",
  },
  histories: {
    arbitrary: audienceArb,
    states: ["visibility-only-keeps-updated-at", "restricted-recipient-enforced", "public-clears-recipients"],
    runs: 35,
    fixedSeeds: [42],
    constructed: [
      {
        name: "visibility-only-edit",
        enters: ["visibility-only-keeps-updated-at"],
        build: (): AudienceHistory => ({ ops: [{ op: "set-vis", visibility: "private" }, { op: "set-vis", visibility: "gated" }] }),
      },
      {
        name: "restricted-then-private",
        enters: ["restricted-recipient-enforced"],
        build: (): AudienceHistory => ({
          ops: [
            { op: "set-all", visibility: "restricted", emails: ["alice@example.com"], tags: [["env", "prod"]] },
            { op: "set-vis", visibility: "private" },
          ],
        }),
      },
      {
        name: "public-wipes-emails",
        enters: ["public-clears-recipients"],
        build: (): AudienceHistory => ({
          ops: [
            { op: "set-all", visibility: "restricted", emails: ["alice@example.com"], tags: [] },
            { op: "set-vis", visibility: "public" },
          ],
        }),
      },
    ],
  },
  // Pure model of the Share state across the operation sequence.
  model: (plan) => {
    const startNow = 1_700_000_000_000;
    let visibility: ShareVisibility = "gated";
    let emails: string[] = [];
    let tags: Record<string, string> = {};
    let updatedAt = startNow;
    let now = startNow;

    const snapshots: Array<{
      settings: ShareSettings;
      updatedAt: number;
      canAuthor: boolean;
      canMember: boolean;
      canAlice: boolean;
      canAnonPublic: boolean;
    }> = [];

    for (const op of plan.ops) {
      now += 1000;
      if (op.op === "set-vis") {
        visibility = op.visibility;
        if (visibility === "public") emails = [];
      } else if (op.op === "set-emails") {
        if (visibility !== "public") emails = dedup(op.emails);
      } else if (op.op === "set-tags") {
        tags = toTagObj(op.tags);
        updatedAt = now;
      } else {
        visibility = op.visibility;
        emails = visibility === "public" ? [] : dedup(op.emails);
        tags = toTagObj(op.tags);
        updatedAt = now;
      }
      snapshots.push({
        settings: { visibility, emails: [...emails], tags: { ...tags } },
        updatedAt,
        canAuthor: true,
        canMember: visibility === "gated" || visibility === "public" || (visibility === "restricted" && emails.includes("member@example.com")),
        canAlice: visibility === "restricted" && emails.includes("alice@example.com"),
        canAnonPublic: visibility === "public",
      });
    }
    const last = snapshots[snapshots.length - 1]!;
    return { snapshots, idempotentSettings: last.settings };
  },
  driver: async (plan, observe) => {
    const env = fakeEnv();
    const store = new Store(env.db, env.bucket);
    const startNow = 1_700_000_000_000;
    const author = "author@example.com";
    const slug = "aaaaaaaaaaaa";
    await store.createToken("000000000001", author, "bot", "d1", startNow, startNow);
    await store.createShare({
      slug, author, title: "Test Share", description: null, tags: "{}",
      body: "<h1>hi</h1>", kind: "page", files: null, size: 11, tokenId: "000000000001",
      now: startNow, limit: 5_000_000_000, expiry: { at: null, set: false },
    });

    let now = startNow;
    let lastPayload: Partial<ShareSettings> = {};
    const snapshots: Array<{
      settings: ShareSettings | null;
      updatedAt: number | null;
      canAuthor: boolean;
      canMember: boolean;
      canAlice: boolean;
      canAnonPublic: boolean;
    }> = [];

    let rev = startNow;
    for (const op of plan.ops) {
      now += 1000;
      if (op.op === "set-vis") {
        observe("reach", "visibility-only-keeps-updated-at");
        if (op.visibility === "public") observe("reach", "public-clears-recipients");
        lastPayload = { visibility: op.visibility };
      } else if (op.op === "set-emails") {
        lastPayload = { emails: dedup(op.emails) };
      } else if (op.op === "set-tags") {
        lastPayload = { tags: toTagObj(op.tags) };
      } else {
        if (op.visibility === "restricted") observe("reach", "restricted-recipient-enforced");
        if (op.visibility === "public") observe("reach", "public-clears-recipients");
        lastPayload = { visibility: op.visibility, emails: dedup(op.emails), tags: toTagObj(op.tags) };
      }
      const res = await store.updateSettingsAtomic(author, slug, lastPayload, startNow, now, rev);
      const saved = res.status === "saved" ? res.settings : null;
      if (res.status === "saved") rev = Number(res.revision);
      const row = await store.share(author, slug);
      const canAuthor = (await store.viewableVersion(author, slug, false, null, { email: foldEmail(author), member: true })) !== null;
      const canMember = (await store.viewableVersion(author, slug, false, null, { email: foldEmail("member@example.com"), member: true })) !== null;
      const canAlice = (await store.viewableVersion(author, slug, false, null, { email: foldEmail("alice@example.com"), member: false })) !== null;
      const canAnonPublic = (await store.viewableVersion(author, slug, true, null)) !== null;
      snapshots.push({
        settings: saved,
        updatedAt: row?.updated_at ?? null,
        canAuthor,
        canMember,
        canAlice,
        canAnonPublic,
      });
    }
    // Check idempotence by repeating the last settings update.
    await store.updateSettingsAtomic(author, slug, lastPayload, startNow, now + 500, rev);
    const afterRepeat = (await store.getSettingsWithMeta(author, slug))?.settings ?? null;
    observe("snapshots", snapshots);
    observe("idempotentSettings", afterRepeat);
  },
  check: (_plan, observations, expected) => {
    const snapshots = observations.find((o) => o.checkpoint === "snapshots")?.value;
    const idempotent = observations.find((o) => o.checkpoint === "idempotentSettings")?.value;
    return (
      differs("snapshots", "audience-and-timestamps", snapshots, expected.snapshots) ??
      differs("idempotentSettings", "settings-idempotence", idempotent, expected.idempotentSettings) ??
      pass
    );
  },
  calibrations: [
    {
      name: "rejects-leaked-restricted-access",
      law: "audience-and-timestamps",
      history: { constructed: "restricted-then-private" },
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === "snapshots" ? { ...o, value: [] } : o)),
    },
  ],
});

type BoardQueryHistory = {
  q: string;
  visibility: "all" | ShareVisibility;
  tagFilter: readonly [string, string | null] | null;
  page: number;
  pageSize: number;
};

const boardArb: fc.Arbitrary<BoardQueryHistory> = fc.record({
  q: fc.constantFrom("", "{", "}", "{}", ":", '":"', 'say "hi"', "\\ test", "plain", "spec", "prod", "bot"),
  visibility: fc.constantFrom<"all" | ShareVisibility>("all", "private", "restricted", "gated", "public"),
  tagFilter: fc.constantFrom<readonly [string, string | null] | null>(
    null,
    ["env", "prod"],
    ["note", 'say "hi" \\ test'],
    ["env", null],
  ),
  page: fc.constantFrom(-1, 0, 1, 2),
  pageSize: fc.constantFrom(1, 2, 10),
});

// Law 3: Author board search, tag filtering, and page clamping without JSON-syntax false positives.
oracleProperty({
  id: "store-board-search-and-pagination",
  owns: ["src/store.ts#Store.uiSharesPage"],
  law: {
    statement: "For every board query, Store.uiSharesPage clamps page to >= 1, excludes expired/deleted/other-Author Shares, matches q strictly against title, slug, token name, and decoded tag keys/values (never raw JSON syntax), and computes exact counts.",
    authority: "DESIGN.md:213-218, CHANGELOG.md:10; Decision by Marcus Neves (GitHub mneves75), 2026-12-04: clamp page <= 0 to 1.",
    limits: "Fixed representative corpus containing untagged, quoted-tag, public, private, expired, deleted, and foreign-Author Shares.",
  },
  histories: {
    arbitrary: boardArb,
    states: ["json-brace-query", "escaped-quote-query", "non-positive-page"],
    runs: 40,
    fixedSeeds: [42],
    constructed: [
      { name: "brace-on-untagged", enters: ["json-brace-query"], build: (): BoardQueryHistory => ({ q: "{", visibility: "all", tagFilter: null, page: 1, pageSize: 10 }) },
      { name: "quoted-tag-needle", enters: ["escaped-quote-query"], build: (): BoardQueryHistory => ({ q: 'say "hi"', visibility: "all", tagFilter: null, page: 1, pageSize: 10 }) },
      { name: "page-zero-clamped", enters: ["non-positive-page"], build: (): BoardQueryHistory => ({ q: "", visibility: "all", tagFilter: null, page: 0, pageSize: 1 }) },
    ],
  },
  model: (plan) => {
    const liveShares = [
      { slug: "aaaaaaaaaaaa", title: "Plain Report", visibility: "gated" as ShareVisibility, tags: {} as Record<string, string>, tokenName: "bot", updatedAt: 1000 },
      { slug: "bbbbbbbbbbbb", title: "Design Spec", visibility: "public" as ShareVisibility, tags: { note: 'say "hi" \\ test', env: "prod" } as Record<string, string>, tokenName: "bot", updatedAt: 2000 },
      { slug: "cccccccccccc", title: "Private Draft", visibility: "private" as ShareVisibility, tags: { env: "dev" } as Record<string, string>, tokenName: "", updatedAt: 3000 },
    ];
    const needle = plan.q.trim().toLowerCase();
    const filtered = liveShares
      .filter((s) => plan.visibility === "all" || s.visibility === plan.visibility)
      .filter((s) => {
        if (!plan.tagFilter) return true;
        const [k, v] = plan.tagFilter;
        if (!Object.hasOwn(s.tags, k)) return false;
        return v === null ? true : s.tags[k] === v;
      })
      .filter((s) => {
        if (needle === "") return true;
        if (s.title.toLowerCase().includes(needle)) return true;
        if (s.slug.toLowerCase().includes(needle)) return true;
        if (s.tokenName.toLowerCase().includes(needle)) return true;
        return Object.entries(s.tags).some(([k, v]) => k.toLowerCase().includes(needle) || v.toLowerCase().includes(needle));
      })
      .sort((a, b) => b.updatedAt - a.updatedAt || a.slug.localeCompare(b.slug));

    const safePage = Math.max(1, plan.page);
    const start = (safePage - 1) * plan.pageSize;
    return {
      total: 3,
      publicTotal: 1,
      filteredTotal: filtered.length,
      slugs: filtered.slice(start, start + plan.pageSize).map((s) => s.slug),
    };
  },
  driver: async (plan, observe) => {
    if (plan.q === "{" || plan.q === "}" || plan.q === "{}") observe("reach", "json-brace-query");
    if (plan.q === 'say "hi"' || plan.q === "\\ test") observe("reach", "escaped-quote-query");
    if (plan.page <= 0) observe("reach", "non-positive-page");

    const env = fakeEnv();
    const store = new Store(env.db, env.bucket);
    const author = "author@example.com";
    const now = Date.now();
    await store.createToken("000000000001", author, "bot", "d1", now, now);
    await store.createToken("000000000002", "other@example.com", "other", "d2", now, now);

    await store.createShare({
      slug: "aaaaaaaaaaaa", author, title: "Plain Report", description: null, tags: "{}",
      body: "<h1>a</h1>", kind: "page", files: null, size: 10, tokenId: "000000000001",
      now: 1000, limit: 5_000_000_000, expiry: { at: null, set: false },
    });
    await store.createShare({
      slug: "bbbbbbbbbbbb", author, title: "Design Spec", description: null, tags: JSON.stringify({ note: 'say "hi" \\ test', env: "prod" }),
      body: "<h1>b</h1>", kind: "page", files: null, size: 10, tokenId: "000000000001",
      now: 2000, limit: 5_000_000_000, expiry: { at: null, set: false },
    });
    await store.setPublic(author, "bbbbbbbbbbbb", true, "000000000001", 2001);
    await store.createShare({
      slug: "cccccccccccc", author, title: "Private Draft", description: null, tags: JSON.stringify({ env: "dev" }),
      body: "<h1>c</h1>", kind: "page", files: null, size: 10, tokenId: "000000000001",
      now: 3000, limit: 5_000_000_000, expiry: { at: null, set: false },
    });
    await store.updateSettingsAtomic(author, "cccccccccccc", { visibility: "private" }, now, 3001, 3000);
    // Add expired, deleted, and foreign-Author Shares that must never appear.
    await store.createShare({
      slug: "dddddddddddd", author, title: "Expired Report", description: null, tags: JSON.stringify({ env: "prod" }),
      body: "<h1>d</h1>", kind: "page", files: null, size: 10, tokenId: "000000000001",
      now: 4000, limit: 5_000_000_000, expiry: { at: 1, set: true },
    });
    await store.createShare({
      slug: "eeeeeeeeeeee", author, title: "Deleted Report", description: null, tags: JSON.stringify({ env: "prod" }),
      body: "<h1>e</h1>", kind: "page", files: null, size: 10, tokenId: "000000000001",
      now: 5000, limit: 5_000_000_000, expiry: { at: null, set: false },
    });
    await store.deleteShare(author, "eeeeeeeeeeee", "000000000001", 5001);
    await store.createShare({
      slug: "ffffffffffff", author: "other@example.com", title: "Plain Report", description: null, tags: JSON.stringify({ env: "prod" }),
      body: "<h1>f</h1>", kind: "page", files: null, size: 10, tokenId: "000000000002",
      now: 6000, limit: 5_000_000_000, expiry: { at: null, set: false },
    });

    const res = await store.uiSharesPage(author, {
      page: plan.page,
      pageSize: plan.pageSize,
      q: plan.q,
      visibility: plan.visibility,
      tags: plan.tagFilter ? [[plan.tagFilter[0], plan.tagFilter[1]]] : [],
      sortBy: "updated_at",
      sortDir: "desc",
      sinceDay: "2020-01-01",
    });
    observe("pageResult", {
      total: res.total,
      publicTotal: res.publicTotal,
      filteredTotal: res.filteredTotal,
      slugs: res.shares.map((s) => s.slug),
    });
  },
  check: (_plan, observations, expected) => {
    const pageResult = observations.find((o) => o.checkpoint === "pageResult")?.value;
    return differs("pageResult", "board-search-and-pagination", pageResult, expected) ?? pass;
  },
  calibrations: [
    {
      name: "rejects-false-positive-search",
      law: "board-search-and-pagination",
      history: { constructed: "brace-on-untagged" },
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === "pageResult" ? { ...o, value: { total: 3, publicTotal: 1, filteredTotal: 1, slugs: ["aaaaaaaaaaaa"] } } : o)),
    },
  ],
});
