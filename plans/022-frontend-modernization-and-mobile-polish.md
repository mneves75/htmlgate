# Plan 022: Frontend Modernization & 5-Pass Sequential Mobile Polish

**Goal:** Modernize `src/ui/` Author boards/forms and `site/` landing UI for v0.6.0, strictly honoring `scripts/lint.mjs` constraints (19 synced `:root` tokens, zero `url()`/`@font-face`, zero-script landing & minted token response), followed by the five `aiforui.dev/polish` passes in strict sequential order.

## Scope
- `src/pages.ts` (`/tokens` creation form with role, slug, TTL, max expiry, allow-public-write, and Ed25519 `attenuatable` options — zero-script when showing newly minted token).
- `src/ui/components/TokensBoardApp.tsx` + `src/ui/app.css` + `src/ui/board-i18n.ts` (role badges, scope metadata, expiry status filter & display, responsive density).
- `site/public/{index.html,en/index.html,style.css}` (updated v0.6.0 capabilities, crisp Departures showcase, zero JS / zero inline style CSP preserved).

## Sequential Polish Protocol (fix & verify each pass before next)
1. `/break-ui` — worst-case overflow/wrapping/empty/huge-count/non-Latin stress test.
2. `/fix-layout-shift` — measure Chromium `layout-shift` entries on throttled cold loads & interactions until `CLS === 0`.
3. `/mobile-native` — 320px/375px/390px viewports, `@media (hover: hover) and (pointer: fine)`, `-webkit-tap-highlight-color: transparent`, `100dvh`, `safe-area-inset-*`, `>=16px` mobile inputs, `>=44px` touch targets.
4. `/review-animations` — explicit properties only (zero `transition: all`), `cubic-bezier(0.23, 1, 0.32, 1)`, `<=200ms`, origin-aware popovers, full `prefers-reduced-motion`.
5. `/emil-design-eng` — tactile press states, focus rings, optical alignment, tooltip/popover timing, `tabular-nums`.

## Verification
- `pnpm run build:ui --check`, `pnpm run lint`, `test/browser.test.ts`, `test/ui-app.test.ts`, `test/a11y.test.ts`, `test/site.test.ts`, `test/reviewer-landing.test.ts`, `pnpm run bench`.
