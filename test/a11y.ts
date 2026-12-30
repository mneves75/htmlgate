// One axe audit for every page test: WCAG 2.x A and AA rules.

/**
 * The audit's violations, given a browser session (pw.ts) that answers `a11y` with axe-core's report. Anything but
 * a report of an audit that ran rules throws, so a broken audit can never pass as clean.
 */
export async function axeViolations(ab: (...args: string[]) => Promise<string>): Promise<{ id: string; nodes: string[] }[]> {
  const out = await ab("a11y", "--json", "--tags", "wcag2a,wcag2aa,wcag21a,wcag21aa,wcag22aa");
  let report: { testEngine?: { name?: unknown }; violations?: unknown; passes?: unknown } | null;
  try {
    report = JSON.parse(out);
  } catch {
    throw new Error(`axe audit gave no report: ${out.slice(0, 200)}`);
  }
  const { violations, passes } = report ?? {};
  if (report?.testEngine?.name !== "axe-core" || !Array.isArray(violations) || !Array.isArray(passes) || passes.length + violations.length === 0) {
    throw new Error(`axe audit failed or is malformed: ${out.slice(0, 200)}`);
  }
  return violations.map((v: { id: string; nodes?: { target: unknown }[] }) => ({ id: v.id, nodes: (v.nodes ?? []).map((n) => JSON.stringify(n.target)) }));
}
