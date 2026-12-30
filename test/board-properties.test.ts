import * as fc from "fast-check";
import { expect, test } from "vitest";
import { boardQuery, formatTagFilterParam, PAGE_SIZE_ITEMS } from "../src/ui/components/board-utils";
import { parseUiSharesQuery, parseUiTokensQuery } from "../src/ui-api";

test("board filters and sorting survive the browser-to-Worker round trip", async () => {
  const text = fc.array(fc.constantFrom("a", " ", "ç", "=", "&", "+", "%", "#", ":", '"', "{", "}"), { maxLength: 30 })
    .map(chars => chars.join(""));
  await fc.assert(fc.property(fc.record({
    page: fc.integer({ min: 1, max: 999 }),
    pageSize: fc.constantFrom(...PAGE_SIZE_ITEMS.map(item => Number(item.value))),
    q: text,
    desc: fc.boolean(),
    field: fc.constantFrom("title", "views_total", "views_recent", "latest_version", "visibility", "updated_at"),
    tokenField: fc.constantFrom("created_at", "last_used_at", "name", "status"),
    values: fc.array(text, { minLength: 1, maxLength: 10 }),
  }), ({ page, pageSize, q, desc, field, tokenField, values }) => {
    const pagination = { pageIndex: page - 1, pageSize };
    const common = { page, pageSize, q: q.trim() };
    const sortDir = desc ? "desc" : "asc";
    const tags = values.map((value, i) => formatTagFilterParam("tag" + i, value));
    const sharesQuery = boardQuery(pagination, q, { id: field, desc }, { visibility: "all", tags });
    const shares = parseUiSharesQuery(new URL("https://example.test/ui/api/shares?" + sharesQuery));
    expect(shares).toMatchObject({
      ...common, sortBy: field, sortDir, visibility: "all", tags: values.map((value, i) => ["tag" + i, value]),
    });
    const tokensQuery = boardQuery(pagination, q, { id: tokenField, desc }, { status: "active" });
    const tokens = parseUiTokensQuery(new URL("https://example.test/ui/api/tokens?" + tokensQuery));
    expect(tokens).toMatchObject({ ...common, sortBy: tokenField, sortDir, status: "active" });
  }), { seed: 712, numRuns: 128 });
});
