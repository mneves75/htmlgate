# Plan 023: Landing redesign for what v0.6.0 actually ships

**Status:** approved on 2026-12-10 (decisions D1 to D6 locked in section 3); execution packages in section 13, integration order in section 14.
**Grounded in:** `9b41f05` (tag `v0.6.0`), plans 019 to 022, `CHANGELOG.md` 0.5.4 and 0.6.0, `site/public/*`, `test/site.test.ts`, `test/reviewer-landing.test.ts`, `scripts/lint.mjs`, `scripts/sync-version.mjs`, `scripts/site-deploy.mjs`, `docs/perf/budgets.json`.
**Scope:** the public landing only (`site/`). The Instance UI (`src/pages.ts`, `src/ui/`) is out of scope except when a shared design token changes.

## 1. Why now

The live site is byte-identical to `site/public/index.html` at `9b41f05` (14,261 B, `0.6.0 · 2026-12-10`), and it still sells the v0.4 product. The v0.6.0 and v0.5.4 work changed what the product is for an agent and for an operator, and almost none of it is on the page.

| Capability shipped | Code anchor | On the landing today |
|---|---|---|
| Scoped token roles (`full`, `publisher`, `slug_writer`), TTL, pinned slug, `allow_public_write`, `created_by_token_id`, `last_used_at` | `migrations/0013_token_scopes.sql`, `plans/019-*.md` | one clause ("papel, prazo ou slug fixo") |
| Offline-attenuatable Ed25519 capabilities (`hgcap1d`/`hgcap1p`/`hgcap1b`), `htmlgate tokens attenuate`, instant root revocation | `src/capability.ts`, `packages/cli/src/capability.ts`, `formal/tla/TokenScopeEnforcement.tla` | the words "capacidade Ed25519 atenuável offline", unexplained |
| CAS blobs, folder delta sync, 250-hash check batches, `--zip` opt-out | `plans/020-*.md`, `src/store.ts`, `src/zip.ts` | the words "atualizações deduplicadas" |
| `htmlgate clone` (zero copy), `htmlgate diff` (1 query), `--key` named upsert, `--if-match` strong ETag (`412`), `--provenance`, raw `text/html` default, `pnpm run storage:inventory` | `packages/cli/src/bin.ts`, `plans/020-*.md` | absent; only `publish`, `public`, `gate`, `list`, `login` appear |
| Opt-in `BodyCache`, creation-time placement (`d1Location`, `r2Location`, `r2Jurisdiction`), cookie-free `contentDomain` | `plans/021-*.md`, `src/index.ts`, `src/cache.ts`, `scripts/setup.mjs` | absent |
| `maxExpiryDays` ceiling and `defaultVisibility: "private"` (v0.5.4) | `src/config.ts`, `test/instance-policy.test.ts` | "Fechado por padrão" without the policy |
| Printable PDF export of any Version (`/s/<slug>/pdf`, `/p/<slug>/pdf`, v0.2.0) | `src/index.ts`, `src/pages.ts` | absent |
| Views per Share (`/metrics`), Tags and recipient e-mails on Share settings (v0.5.0) | `src/ui/`, `src/pages.ts` | absent |
| Homebrew tap as the macOS install path | `Formula/htmlgate.rb`, `README.md`, `pnpm run cli:install` | absent; the install block still says `pnpm run build:cli && npm install -g ./packages/cli`, which `README.md` calls the path not to mix with Homebrew |

Three of these are not "missing features" but inconsistencies a reader can check: the install path contradicts the README, the default-visibility claim omits the policy that changes it, and the one sentence about tokens names a mechanism (Ed25519 attenuation) without saying what it buys.

## 2. What the redesign may not break

Every line here is enforced today; the redesign is only done when all of them are still green.

| Gate | Where | What it means for the redesign |
|---|---|---|
| Zero script, strict CSP `default-src 'none'; style-src 'self'; img-src 'self'; media-src 'self'` | `site/src/worker.ts:9`, `test/site.test.ts:141-149` | no `<script>`, no `on*=` handlers, no inline `style=`, no `<style>`, no `<iframe>`, no `<form>`, no `<base>`, no `<meta http-equiv>`; every `src`/`href` on a resource is root-relative |
| No raster images on the landings | `test/reviewer-landing.test.ts:59` (`<img`, `<blockquote` banned) | product visuals must be HTML, CSS and inline SVG |
| No `url()`, `@font-face`, `@import` in CSS | `scripts/lint.mjs` (`no-css-url-or-font-face`), `test/reviewer-landing.test.ts:182-184` | system font stacks only, no background images |
| 19 shared design tokens plus `--focus` and `--accent` identical to `src/pages.ts` `BASE_CSS` | `scripts/lint.mjs:176-222` | a palette change touches `src/pages.ts` and `site/public/style.css` in the same commit |
| Copy rules | `test/reviewer-landing.test.ts:43-80` | every money amount is zero and at least one exists; no user counts, ratings, logos, stars, testimonials; no em or en dashes; no "not just X, it's Y"; each page stays in its own language (5:1 word ratio) |
| EN/PT parity | `test/reviewer-landing.test.ts:82-106`, `test/site.test.ts:151-156` | same sizes, flags, commands, ids, element counts and section order; the install block is the same shell script apart from comments |
| Claims match the code | `test/reviewer-landing.test.ts:108-149` | `20` Versions (`src/store.ts:22`), `2 MiB` (`src/api.ts:21`), `5 GB` (`src/config.ts:45`), `Node 26` (`package.json`); every `pnpm run X` exists; every `cp` source exists; the five CLI verbs checked today exist in `packages/cli/src/bin.ts` |
| Links and anchors resolve | `test/reviewer-landing.test.ts:151-175` | every `#anchor` and `aria-labelledby` has a target; no link to `app.htmlgate.com`; one canonical origin across Worker, deploy script, pages and sitemap |
| Browser contract | `test/site.test.ts:302-339`, `test/reviewer-landing.test.ts:425-459` | first Tab is `.skip`; at 1280 px `.cmd` sits to the right of `.copy`; `.film-picker > summary` reveals exactly 2 `.film video`; at least 5 `<details>`; the FAQ opens without script; every link is visible and tabbable at 1280 px; `--accent` resolves |
| Accessibility | `test/a11y.ts` | 0 axe violations (WCAG 2.x A and AA) on all four pages at 1280, 375 and 320 px, light and dark, including with the skip link shown and the videos expanded; no horizontal scroll |
| Head and social card | `test/site.test.ts:66-130` | exact title, description, `og:*` and `twitter:*` strings; `og:image` is the 1600x900 JPEG under 5 MB; the hreflang trio; one visible link to the other language |
| Worker behaviour | `test/site.test.ts:211-300` | HSTS, `www` 301 keeping path and query, `/app` 302, 405 on writes, `cache-control: public, max-age=300`, cross-origin resource policy on `/media/`, `noindex` on the preview host, robots and sitemap |
| Frozen performance budgets | `docs/perf/budgets.json` | "no zero-script page above baseline by more than 1% or 1 KB"; landing warm TTFB p50 at most 50 ms; `pnpm run bench` after page changes |
| Version and release stamps | `scripts/sync-version.mjs` | exactly one `<span class="version">` and one `<time class="release-date">` per landing file |
| Deploy path | `scripts/site-deploy.mjs`, `AGENTS.md` | `pnpm run site:deploy --preview` first; `--live` only with the owner's OK; live always attaches `htmlgate.com` and `www` together |

## 3. Decisions (locked by the owner on 2026-12-10)

- **D1, byte ceiling:** each landing HTML at most 18,000 B raw and 6,000 B gzip; `style.css` at most 20,000 B raw and 6,000 B gzip. Today: `index.html` 14,261 B, `en/index.html` 14,039 B, `style.css` 16,060 B raw (gzip 4,912 / 4,674 / 4,368). The ceiling is pinned by an executable check, not by prose.
- **D2, images:** the ban on `<img>` stays. Product frames are HTML, CSS and inline SVG.
- **D3, routes:** the four URLs stay.
- **D4, install block:** Homebrew first, the from-checkout path as the fallback, identical in both languages apart from comments.
- **D5, film:** the two videos stay behind `.film-picker`; the section moves above the FAQ.
- **D6, language:** this plan stays in English.

## 4. Design direction

Keep the departures-board identity: dark `--board` hero, split-flap cells, `--signal` yellow, system type, 4 px radius, tabular numerals. It is distinctive, already tokenized, and passes every gate above. Replacing it would cost more than it buys.

Change these six things:

1. **Show the product, not only the pitch.** Two static frames: the publisher side (command plus board, extended with a token role, an expiry and a publish key) and the reader side (sign-in gate, then the viewer bar with title, Version and Export PDF). Both are markup, so D2 holds.
2. **Cut prose density.** "O que vem no pacote" is six paragraphs; it becomes a six-item spec grid with a short label and one sentence each. The cost list keeps its facts with shorter cells.
3. **Give dark mode a rhythm.** Today every section reads as the same dark field. Alternate `--ground` and `--sunken` decisively and give the agent section the `--board` treatment, so the page has one dark band besides the hero.
4. **One dealt moment.** The flap-in on the board rows stays the only entrance (`<= 200 ms`, `cubic-bezier(.23,1,.32,1)`, off under reduced motion). No scroll reveals, no parallax, no carousels, no autoplay.
5. **Type.** System stacks only. Keep the clamp scale, keep `tabular-nums` where numbers repeat, keep headings to two lines at 390 px.
6. **Mobile.** 320 px stays at zero horizontal scroll; the board already drops the "Atualizado" column at 30 rem; new frames stack instead of shrinking; every control outside running text is at least 44 px tall on coarse pointers.

Never: raster images (unless D2 changes), web fonts, `url()`, gradient accents, pill buttons, `01/02/03` labels, italic headline accents, cream grounds, em or en dashes, scroll-triggered animation, any number that reads as traction.

## 5. Target information architecture

One idea per section, one or two screens each at 1440x900, 60 to 80 words per screen outside the frames.

| # | id | One idea | Visual | Change |
|---|---|---|---|---|
| 1 | hero | one command publishes, one sign-in protects | command plus board frame (`.copy` and `.cmd` kept) | extend the board with role, expiry and key columns |
| 2 | `problem` | HTML keeps the interaction a screenshot loses | type only | two paragraphs become one plus one line |
| 3 | `how-it-works` | three steps, the first one once | numbered route | step 2 becomes the scoped token; step 3 shows `--slug` and `--key` |
| 4 | `agent` (new) | the CLI an agent can drive | verb and flag table in board style | new |
| 5 | `reader` (new) | what the reader gets after signing in | viewer frame: gate, title, Version, Export PDF | new |
| 6 | `what-you-get` | the package, scannable | six-item spec grid | rewrite |
| 7 | `cost` | htmlgate is free, Cloudflare bills you | definition list | shorter cells, same facts |
| 8 | `not-for` | who should not install it | list | keep |
| 9 | `film` | the product in motion | two videos behind the picker | move above the FAQ |
| 10 | `questions` | the doubts everyone has | `<details>` list | five entries become seven (attenuation, clone and diff, opt-in cache and content domain) |
| 11 | `install` | put it in the air | command block plus two buttons | Homebrew first (D4) |
| 12 | footer | version, date, privacy, language | one line | keep |

## 6. Copy plan

The only numbers allowed are the ones with a code anchor; everything else that looks like a number must be zero money.

| Fact | Anchor |
|---|---|
| 20 Versions kept | `src/store.ts:22` |
| 2 MiB per page | `src/api.ts:21` |
| 10 MiB per site zip | `src/zip.ts:11` |
| 5 GB counted storage | `src/config.ts:45` |
| Node 26 | `package.json` `engines` |
| 30-day default expiry, `maxExpiryDays` from 1 to 3650 | `README.md`, `src/config.ts` |
| Roles `full`, `publisher`, `slug_writer` | `migrations/0013_token_scopes.sql` |
| Capability chain depth, header size, proof-of-possession window | `src/capability.ts` (read before writing the number) |
| Delta check batch size | `packages/cli/src/bin.ts` (read before writing the number) |

Rules for the rewrite: write pt-BR and en-US in the same commit; keep the visible sets of sizes, flags, commands and ids identical; no dashes; keep the FAQ's page-count sentence true (the Worker does not change); keep every money amount at zero.

## 7. Engineering phases

| Phase | Work | Verification |
|---|---|---|
| 0 | Decisions D1 to D6. Install dependencies. Capture the baseline: raw and gzip bytes of the five landing files, `pnpm run lint`, the two landing test files, `pnpm run bench`, and screenshots at 1440, 1024, 768, 390 and 320 px in light and dark, stored outside the repo and removed at the end | baseline recorded before any edit |
| 1 | Copy only, markup untouched: rewrite the text nodes of `site/public/index.html` and `site/public/en/index.html` | `pnpm exec vitest run test/site.test.ts test/reviewer-landing.test.ts` |
| 2 | Structure: new sections `agent` and `reader`, nav links, section order identical in both languages. Keep `.skip`, `.copy`, `.cmd`, `.film-picker`, `.film video`, the install `<pre tabindex="0" aria-label="Comandos…"><code>` shape and the `details` count, or change the test in the same commit | same two files |
| 3 | CSS: extend `site/public/style.css`; no `url()`; tokens unchanged unless a palette change is approved, in which case `src/pages.ts` changes with it | `pnpm run lint` |
| 4 | Frames: build the reader frame and the CLI table as static markup; check layout shift and 320 px | plan 022's five sequential passes (`break-ui`, `fix-layout-shift`, `mobile-native`, `review-animations`, `emil-design-eng`), one at a time |
| 5 | Full gates | `pnpm run check`, `pnpm run bench`; `pnpm run mutate` only if `src/` changed |
| 6 | Deploy | `pnpm run site:deploy --preview`, review in a real browser at desktop and mobile widths in light and dark; `--live` only with the owner's OK; then check the apex bytes and headers, the `www` redirect, `/app`, the social card and the absence of `x-robots-tag` |

## 8. Test and lint changes that ship with the redesign

1. `test/reviewer-landing.test.ts`: replace the fixed five-verb and four-flag checks with "every `htmlgate <verb>` and every `--flag` in the visible text exists in `packages/cli/src/bin.ts`". Today only `publish`, `public`, `gate`, `list`, `login` and `--slug`, `--output`, `--public`, `--title` are verified, so `clone`, `diff`, `tokens` and `--key` could be advertised without a check.
2. A byte ceiling for the five landing files, as a test or a `scripts/lint.mjs` rule, so the ceiling from D1 cannot regress silently. Prose in a plan does not hold; an executable check does.
3. `test/site.test.ts`: update the `PAGES` table if the title, description or social image changes, and any selector listed in Phase 2.
4. `docs/perf/budgets.json`: only with the owner's approval (D1).
5. `plans/README.md`: add the 023 row under a new release heading when the owner schedules it.

## 9. Risks

| Risk | Mitigation |
|---|---|
| The two new sections break the byte ceiling | D1 first; tight copy, existing classes, no new assets |
| EN/PT drift | one commit for both files; the parity test is the gate |
| Copy-rule traps (dashes, "not just X", non-zero money, traction-looking numbers) | the fact sheet in section 6 is the only source of numbers |
| Selector contract | the list in Phase 2; changing a selector means changing its test in the same commit |
| Dark-mode contrast on the new board band | axe at 320, 375 and 1280 in both schemes, including with the skip link shown |
| Stale social card | regenerate `media/htmlgate-15s.jpg` at 1600x900 and update both alt strings if the hero changes |
| Version stamps | `pnpm run version:sync` after any version or date change |
| Scope creep into the Instance UI | `src/` changes only when a shared token changes |

## 10. Acceptance criteria

- `pnpm run check` green with 0 lint findings.
- 0 axe violations on `/`, `/en/`, `/privacidade/` and `/en/privacy/` at 1280, 375 and 320 px, light and dark; no horizontal scroll; first Tab is the skip link.
- Landing bytes inside the D1 ceiling.
- Layout shift 0 and `pnpm run bench` landing warm TTFB p50 at most 50 ms, or unchanged against the Phase 0 baseline.
- Every capability the owner keeps from the table in section 1 is visible in both languages and traceable to a code anchor.
- Parity green, install block identical, every verb and flag on the page present in `bin.ts`.
- Preview reviewed in a real browser; live deployed only after the owner's OK, with the apex, `www`, `/app` and social card checked afterwards.

## 11. Out of scope

The Instance UI and its bundles, new languages, documentation or changelog routes, Worker or analytics changes, pricing, and any social proof (banned by the copy rules).

## 12. What this plan did not verify

When this plan was written, `pnpm run check` had not run: the worktree had no `node_modules`, so every gate in section 2 came from reading the tests, the lint script and the budgets file. Phase 0 then ran it green before any change (section 15).

## 13. Execution: ten parallel work packages

All ten run at once on `opencode-go/deepseek-v4.1-flash` (DeepSeek V4.1 Flash 1017, the flash tier of this session's own provider, which is the model the owner asked for). Each worker reads the repository and writes exactly one file to a scratch directory outside the repository. No worker edits the repository, installs dependencies, runs the test suite or starts a subagent. This session writes the landing files and the tests.

| # | Package | Output | Done when |
|---|---|---|---|
| W1 | Facts audit | `01-facts.md` | every number and claim the copy may use has a `file:line` anchor, plus the full inventory of CLI verbs and flags; anything unverified is marked |
| W2 | pt-BR copy | `02-copy-pt.md` | all twelve sections filled, element counts match the contract, copy rules respected, byte estimate given |
| W3 | en-US copy | `03-copy-en.md` | same slots, same counts, same numbers, flags and commands as W2 |
| W4 | Product frames | `04-frames.html` | publisher board extension and reader frame as static HTML in both languages, agreed class names only, no images, no inline styles, no scripts |
| W5 | CSS | `05-style.md` | minified CSS to append, plus the class map, contrast pairs and byte count |
| W6 | Head and social | `06-head-seo.md` | new title, description and social strings for both languages, plus the exact `test/site.test.ts` and sitemap edits |
| W7 | Test and lint changes | `07-tests.md` | copy-pasteable snippets for the verb and flag check, the byte ceiling and the selector contract |
| W8 | Accessibility and mobile audit | `08-a11y-mobile.md` | ranked risk list with the axe rules most likely to fire and the 320 px failure modes |
| W9 | Bytes and performance budget | `09-bytes-perf.md` | measured sizes, cost of each new section, trimming plan inside the D1 ceiling |
| W10 | Adversarial review | `10-adversarial-review.md` | ranked findings against this plan and the gates, each with evidence and a fix |

Every brief carries the same four blocks verbatim: the ten hard constraints of section 2, the fact sheet of section 6, the class-name contract and the element-count contract.

**Class-name contract.** Existing classes stay as they are: `.wrap .head .alt .button .quiet .actions .cmd .board .flap .st .route .directory .facts .list .faq .film .film-picker .install .plate .legal .skip .top .brand .mark .hero .copy .sub .fine .publish-example .prose .note .version .release-date`. New: `.spec-grid` (the six-item package grid), `.verbs` (the CLI verb table), `.frame` with `.frame-bar`, `.frame-body`, `.gate-card` and `.viewer-bar` (the two product frames), and `#agent` as the one extra dark band.

**Element-count contract (identical in both languages).** Hero: 1 h1, 1 `.sub`, 2 buttons, 1 `.fine`, 1 `.cmd`, 1 `.board` with 4 body rows. `problem`: 1 h2, 2 p. `how-it-works`: 1 h2, 1 p, 3 li each with 1 h3 and 1 p. `agent`: 1 h2, 1 p, 1 `.verbs` table. `reader`: 1 h2, 1 p, 1 `.frame`. `what-you-get`: 1 h2, 1 p, 6 li each with 1 h3 and 1 p. `cost`: 1 h2, 1 p, 5 definition rows. `not-for`: 1 h2, 4 li. `film`: 1 h2, 1 `.film-picker` with 2 figures. `questions`: 1 h2, 7 details. `install`: 1 h2, 1 p, 1 pre, 1 `.note`, 2 buttons. Footer: 1 p and 2 nav links.

## 14. Integration order (this session)

1. Read the ten outputs; reject any that violates a hard constraint and record why.
2. Write `site/public/index.html` and `site/public/en/index.html` from W2, W3 and W4, as one change.
3. Append W5's CSS to `site/public/style.css`, leaving the 19 tokens untouched.
4. Apply W6's head strings and W7's test and lint changes, including the D1 byte ceiling.
5. `pnpm install` once, then `pnpm run lint`, the two landing test files, `pnpm run check` and `pnpm run bench`.
6. Fix findings in at most two rounds, then one fresh-context review of the diff before any deploy.
7. `pnpm run site:deploy --preview`, review in a real browser at desktop and mobile widths in light and dark, then `--live` only with the owner's OK.

## 15. Outcome of the integration

- Phase 0 baseline was green: `pnpm run lint` clean and the two landing test files at 82 of 82.
- Deviations from this plan, each made for truth: the hero board mirrors the real Shares board columns (`src/pages.ts`), not the token columns. The `agent` section is a verb table, not a token board. The reader frame has no fake controls. `clone` is not called zero-copy, because a page body is copied. `diff` is described as listing the files that changed between two Versions of a site, because it only accepts content-addressed site Versions (`src/store.ts` returns `not-cas`, and the API answers 400).
- The fresh-context review also restored the clause that `htmlgate public` opens later Versions too (the CLI's own warning), and added "by default" to the 30-day expiry.
- New gates: the `<title>` pin, the CLI verb and flag check read from `packages/cli/src/bin.ts`, `checkLandingBytes` with a raw case and a gzip-only case, and a browser check that every `.board`, `.verbs` and `.frame` fits its column at 768, 1024, 1100, 1280 and 1440 px. That check caught the six-column hero board spilling up to 116 px out of its column in the two-column hero. The fix narrows cell padding from 64rem and hides "Por" below 80rem and "30 dias" below 70rem.
- Open for the owner: `docs/perf/budgets.json` still says "1% or 1 KB" over the zero-script baseline. The landing grows about 0.8 KB gzip, which is inside the 1 KB reading and outside the 1% one. The file was not touched. `style.css` sits at 19,953 of its 20,000 B raw ceiling.
