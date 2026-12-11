# Landing reflow and release verification

Baseline: v0.6.1 (e352ae8). A 320 CSS pixel viewport reportedly leaves the
Portuguese example board 11 px outside its column. Reproduce before editing.
A passing page scroll check alone cannot establish this claim.

## Evidence and decision order

1. Compare the served documents and stylesheet against the release. Inventory
   the site Worker, localized routes, CLI examples, setup, version generation,
   application entry points and existing automated coverage. Keep synthetic
   fixtures local and record any unreviewed areas.
2. In Chromium, wait for animations to finish. Compare each table and frame
   with its parent's content box in both languages. Start at 320 and 375,
   then probe either side of the CSS breakpoints and desktop widths. Check
   visible cells, document width and the command independently. A single
   clipped identifier or a new horizontal scrollbar rejects the fix.
3. Isolate intrinsic widths by varying one CSS declaration at a time. Prefer
   reclaiming spacing over removing information. Preserve the existing
   column policy, text size, focus behavior, motion preferences and byte caps.
4. Recheck the complete public route set, keyboard navigation, FAQ, film,
   translations, dark and light modes, missing routes and axe results.
   Run the repository check and benchmark. Keep inconclusive timings separate
   from failures. Confirm the CLI archive and generated versions agree.
5. Freeze the candidate for independent review and the production gate.
   Publish main and tag atomically only after acceptance. Check CI, deploy
   the Instance through setup, verify smoke, then deploy the site through
   site:deploy --live. Compare served bytes and repeat geometry checks.
   Stop on mismatch and retain previous Worker IDs for rollback.

## Standards and limits

[WCAG reflow](https://www.w3.org/WAI/WCAG22/Understanding/reflow.html)
uses 320 CSS pixels. The column margin is an additional project invariant.
[Grid sizing](https://www.w3.org/TR/css-grid-2/#min-size-auto) and
[table sizing](https://www.w3.org/TR/CSS22/tables.html#auto-table-layout)
explain intrinsic constraints. Check actual rendered dimensions because
system fonts and engine algorithms vary. A Chromium pass does not prove
WebKit or Gecko behavior. Keep these checks when copy or fonts change.

## Measurements on the candidate

- All 14 public assets fetched from production matched the v0.6.1 Git
  objects, including the custom missing-page response and both video files.
- Before editing CSS, the browser test failed on the Portuguese board by
  21 px at 320 and 27 px at 481. The exact measurements depend on fonts.
  The first failure involves three visible columns. At 481 the timestamp
  returns and the wider cell padding also takes effect.
- Through 480 px, reduce horizontal cell padding, badge spacing and the
  space between identifier characters. From above 30 rem through 44 rem,
  use the same half-rem cell padding as the two-column desktop layout.
- A local Chromium sweep used the two documents with inline candidate CSS,
  no video elements and animations disabled. At each integer width from
  320 through 1500, compare document width, the four component right edges
  and the scroll and client widths of 57 cells per language. No excess over
  half a CSS pixel was observed in 2,362 samples. This isolated measurement
  complements the real Worker tests and cannot establish cross-engine parity.
