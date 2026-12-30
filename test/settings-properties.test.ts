// Properties of Share settings: what the parsers accept, what an edit changes, and what the board's search finds.
import * as fc from "fast-check";
import { expect, test } from "vitest";
import { parseSettings } from "../src/api";
import { readShareSettingsForm, type ShareSettings } from "../src/share-settings";
import type { ShareVisibility } from "../src/share-visibility";
import { AUTHOR, BY, storeEnv } from "./model-world";

const visibility = fc.constantFrom<ShareVisibility>("private", "restricted", "gated", "public");

// f044238, 2982c6d
test("accepted emails are trimmed, folded in ASCII only and unique; control characters and empty edits are refused", async () => {
  const email = fc.constantFrom("Alice@Example.COM", "  alice@example.com\t", "Bob+Tag@Example.org", "AlKice@Example.com");
  await fc.assert(
    fc.property(visibility, fc.array(email, { maxLength: 4 }), async (v, emails) => {
      const folded = emails.map((e) => e.replace(/^[ \t]+|[ \t]+$/g, "").replace(/[A-Z]/g, (c) => c.toLowerCase()));
      expect(parseSettings({ visibility: v, emails })).toEqual({ visibility: v, emails: [...new Set(folded)] });
    }),
  );
  for (const code of [0x85, 0x9b, 0x202a, 0x202e, 0x2066, 0x2069]) expect(() => parseSettings({ emails: [`a@example.com${String.fromCharCode(code)}`] })).toThrow();
  expect(() => parseSettings({ visibility: undefined })).toThrow();
  // The settings form bounds the depth of its tags as the API does.
  const nested = '{"a":'.repeat(20) + "1" + "}".repeat(20);
  const form = new Request("https://app.example.com/s/aaaaaaaaaaaa/settings", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: `visibility=gated&emails=&tags=${encodeURIComponent(nested)}&revision=1` });
  expect(await readShareSettingsForm(form)).toBe(400);
});

const NOW = 1_700_000_000_000;
const share = (env: ReturnType<typeof storeEnv>, slug: string, at: number, over: object = {}) =>
  env.store.createShare({ slug, author: AUTHOR, title: slug, description: null, tags: "{}", body: "x", kind: "page", files: null, size: 1, tokenId: BY, now: at, limit: 1 << 30, expiry: { at: null, set: false }, ...over });

// f044238, a9e5dc7: an edit keeps what it does not name, and only a tags edit moves updated_at.
test("after any edits the settings are their fold, updated_at follows tags only, and repeating the last changes nothing", async () => {
  const emails = fc.uniqueArray(fc.constantFrom("alice@example.com", "bob@example.com"), { maxLength: 2 });
  const tags = fc.dictionary(fc.constantFrom("env", "note"), fc.constantFrom("prod", 'say "hi" \\ test', ""), { maxKeys: 2 });
  const edit = fc.record({ visibility, emails, tags }, { requiredKeys: [] }).filter((e) => Object.keys(e).length > 0);
  await fc.assert(
    fc.property(fc.array(edit, { minLength: 1, maxLength: 5 }), async (edits) => {
      const env = storeEnv();
      await share(env, "aaaaaaaaaaaa", NOW);
      const want: ShareSettings = { visibility: "gated", emails: [], tags: {} };
      let updated = NOW;
      let revision = NOW;
      const save = async (patch: Partial<ShareSettings>, at: number) => {
        const result = await env.store.updateSettingsAtomic(AUTHOR, "aaaaaaaaaaaa", patch, NOW, at, revision);
        if (result.status !== "saved") throw new Error(result.status);
        revision = Number(result.revision);
        return result.settings;
      };
      for (const [i, patch] of edits.entries()) {
        const at = NOW + (i + 1) * 1000;
        Object.assign(want, patch);
        if (want.visibility === "public") want.emails = [];
        if (patch.tags) updated = at;
        expect(await save(patch, at)).toEqual(want);
        expect((await env.store.share(AUTHOR, "aaaaaaaaaaaa"))!.updated_at).toBe(updated);
      }
      expect(await save(edits.at(-1)!, NOW + 60_000)).toEqual(want);
    }),
    { numRuns: 40 },
  );
});

// 2982c6d: the search matched the JSON's own syntax and missed quotes a tag holds.
test("the board finds exactly the live Shares of its Author whose title, slug, key name or tags hold the text", async () => {
  const env = storeEnv();
  env.sqlite.prepare("INSERT INTO tokens (id, author, name, digest, created_at) VALUES ('t2', 'other@example.com', 'other', 'd2', 0)").run();
  const listed = [
    { slug: "aaaaaaaaaaaa", title: "Plain Report", visibility: "gated", tags: {} },
    { slug: "bbbbbbbbbbbb", title: "Design Spec", visibility: "public", tags: { note: 'say "hi" \\ test', env: "prod" } },
    { slug: "cccccccccccc", title: "Private Draft", visibility: "private", tags: { env: "dev" } },
  ] as const;
  for (const [i, s] of listed.entries()) await share(env, s.slug, 1000 * (i + 1), { title: s.title, tags: JSON.stringify(s.tags) });
  await env.store.setPublic(AUTHOR, "bbbbbbbbbbbb", true, BY, 2001);
  await env.store.updateSettingsAtomic(AUTHOR, "cccccccccccc", { visibility: "private" }, Date.now(), 3001, 3000);
  const prod = JSON.stringify({ env: "prod" });
  await share(env, "dddddddddddd", 4000, { tags: prod, expiry: { at: 1, set: true } });
  await share(env, "eeeeeeeeeeee", 5000, { tags: prod });
  await env.store.deleteShare(AUTHOR, "eeeeeeeeeeee", BY, 5001);
  await share(env, "ffffffffffff", 6000, { tags: prod, author: "other@example.com", tokenId: "t2", title: "Plain Report" });

  await fc.assert(
    fc.property(
      fc.constantFrom("", "{", "}", "{}", ":", '":"', 'say "hi"', "\\ test", "plain", "spec", "prod", "cli"),
      fc.constantFrom<"all" | ShareVisibility>("all", "private", "restricted", "gated", "public"),
      fc.constantFrom<[string, string | null][]>([], [["env", "prod"]], [["note", 'say "hi" \\ test']], [["env", null]]),
      fc.integer({ min: -1, max: 2 }),
      fc.constantFrom(1, 2, 10),
      async (q, vis, tags, page, pageSize) => {
        const found = [...listed].reverse().filter(
          (s) =>
            (vis === "all" || s.visibility === vis) &&
            tags.every(([k, v]) => Object.hasOwn(s.tags, k) && (v === null || (s.tags as Record<string, string>)[k] === v)) &&
            [s.title, s.slug, s.slug.startsWith("c") ? "" : "cli", ...Object.entries(s.tags).flat()].some((text) => text.toLowerCase().includes(q)),
        );
        const res = await env.store.uiSharesPage(AUTHOR, { page, pageSize, q, visibility: vis, tags, sortBy: "updated_at", sortDir: "desc", sinceDay: "2020-01-01" });
        const start = (Math.max(1, page) - 1) * pageSize;
        expect([res.total, res.publicTotal, res.filteredTotal, res.shares.map((s) => s.slug)]).toEqual([3, 1, found.length, found.slice(start, start + pageSize).map((s) => s.slug)]);
      },
    ),
    { numRuns: 300 },
  );
});
