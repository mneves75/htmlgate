import { afterAll, describe, expect, test } from "vitest";
import { writeZip } from "../packages/cli/src/zip";
import { AUTHOR, PAGE, startInstance, stopAccess, VIEWER } from "./reviewer-beta10-harness";

const enc = new TextEncoder();
const DAY = 86_400_000;
const siteZip = () => writeZip([{ path: "index.html", data: enc.encode("<!doctype html><title>s</title><p>ok</p>") }]);

afterAll(async () => {
  await stopAccess();
});

describe("instance policy: defaultVisibility=private and maxExpiryDays=5", () => {
  test("creates HTML and ZIP Shares as private (Author-only) and enforces the 5-day expiry ceiling across POST, PUT, PATCH, and onboard", async () => {
    const inst = await startInstance({
      EXPIRY_DAYS: "5",
      MAX_EXPIRY_DAYS: "5",
      DEFAULT_VISIBILITY: "private",
    });
    const onboard = await inst.api("GET", "/api/onboard");
    expect(onboard.status).toBe(200);
    expect(onboard.json.default_visibility).toBe("private");
    expect(onboard.json.expiry.default_days).toBe(5);
    expect(onboard.json.expiry.max_days).toBe(5);
    expect(onboard.json.expiry.rule).toContain("5 days");
    expect(onboard.json.expiry.rule).toContain("PUT or PATCH to /api/shares/:slug without expires_at shortens any existing expiry beyond 5 days (or never) to the ceiling");

    const before = Date.now();
    const createdHtml = await inst.api("POST", "/api/shares", { html: PAGE, title: "Private doc" });
    expect(createdHtml.status).toBe(201);
    expect(createdHtml.json.public).toBe(false);
    expect(createdHtml.json.visibility).toBe("private");
    expect(createdHtml.json.expires_at).toBeGreaterThanOrEqual(before + 5 * DAY);
    expect(createdHtml.json.expires_at).toBeLessThanOrEqual(Date.now() + 5 * DAY);

    const slug = createdHtml.json.slug as string;
    expect((await inst.api("GET", `/api/shares/${slug}`)).json.visibility).toBe("private");
    expect((await inst.api("GET", `/api/shares/${slug}/settings`)).json.visibility).toBe("private");
    expect((await inst.call(`/s/${slug}`, { as: AUTHOR })).status).toBe(200);
    expect((await inst.call(`/s/${slug}`, { as: VIEWER })).status).toBe(404);
    expect((await inst.call(`/p/${slug}`)).status).toBe(404);

    // ZIP creation also defaults to private and respects the 5-day expiry.
    const createdZip = await inst.api("POST", "/api/shares?title=PrivateZip", siteZip(), inst.zipHeaders);
    expect(createdZip.status).toBe(201);
    expect(createdZip.json.public).toBe(false);
    expect(createdZip.json.visibility).toBe("private");
    expect((await inst.call(`/s/${createdZip.json.slug}`, { as: VIEWER })).status).toBe(404);
    expect((await inst.call(`/s/${createdZip.json.slug}`, { as: AUTHOR })).status).toBe(200);

    // Explicit date within 5 days is allowed.
    const twoDays = Date.now() + 2 * DAY;
    const within = await inst.api("POST", "/api/shares", { html: PAGE, title: "2d", expires_at: twoDays });
    expect(within.status).toBe(201);
    expect(within.json.expires_at).toBe(twoDays);

    // Dates > 5d or null ("never") are rejected on POST (HTML + ZIP), PUT, and PATCH.
    const tooFar = Date.now() + 6 * DAY;
    for (const bad of [null, tooFar]) {
      const rPost = await inst.api("POST", "/api/shares", { html: PAGE, title: "bad", expires_at: bad });
      expect([rPost.status, rPost.json?.error?.code]).toEqual([400, "invalid_expiry"]);
      const q = bad === null ? "never" : String(bad);
      const rZip = await inst.api("POST", `/api/shares?title=BadZip&expires_at=${q}`, siteZip(), inst.zipHeaders);
      expect([rZip.status, rZip.json?.error?.code]).toEqual([400, "invalid_expiry"]);
      const rPut = await inst.api("PUT", `/api/shares/${slug}`, { html: PAGE + "v2", expires_at: bad });
      expect([rPut.status, rPut.json?.error?.code]).toEqual([400, "invalid_expiry"]);
      const rPatch = await inst.api("PATCH", `/api/shares/${slug}`, { expires_at: bad });
      expect([rPatch.status, rPatch.json?.error?.code]).toEqual([400, "invalid_expiry"]);
    }

    // PATCH within 5 days succeeds.
    const fourDays = Date.now() + 4 * DAY;
    const okPatch = await inst.api("PATCH", `/api/shares/${slug}`, { expires_at: fourDays });
    expect(okPatch.status).toBe(200);
    expect(okPatch.json.expires_at).toBe(fourDays);
  });

  test("invalid MAX_EXPIRY_DAYS or DEFAULT_VISIBILITY fails closed with 503", async () => {
    const badMax = await startInstance({ MAX_EXPIRY_DAYS: "5", EXPIRY_DAYS: "6" });
    expect((await badMax.call("/api/onboard")).status).toBe(503);
    const emptyMax = await startInstance({ MAX_EXPIRY_DAYS: "" });
    expect((await emptyMax.call("/api/onboard")).status).toBe(503);
    const badVis = await startInstance({ DEFAULT_VISIBILITY: "public" });
    expect((await badVis.call("/api/onboard")).status).toBe(503);
    const emptyVis = await startInstance({ DEFAULT_VISIBILITY: "   " });
    expect((await emptyVis.call("/api/onboard")).status).toBe(503);
  });

  test("PUT and PATCH without expires_at clamp legacy NULL (never) and >maxExpiryDays expiries while preserving shorter ones", async () => {
    const inst = await startInstance({
      EXPIRY_DAYS: "5",
      MAX_EXPIRY_DAYS: "5",
      DEFAULT_VISIBILITY: "private",
    });
    const seedLegacy = async (title: string, expiresAt: number | null) => {
      const created = await inst.api("POST", "/api/shares", { html: PAGE, title });
      expect(created.status).toBe(201);
      inst.fake.sqlite.prepare("UPDATE shares SET expires_at = ?, expiry_set = 1 WHERE slug = ?").run(expiresAt, created.json.slug);
      return created.json.slug as string;
    };

    const farFuture = Date.now() + 30 * DAY;
    const shortKeep = Date.now() + 2 * DAY;

    // 1. PUT (HTML + ZIP) without expires_at clamps NULL and >5d to <=5d, while preserving 2d.
    const slugNeverPut = await seedLegacy("legacy-never-put", null);
    const slugFarPut = await seedLegacy("legacy-far-put", farFuture);
    const slugShortPut = await seedLegacy("legacy-short-put", shortKeep);

    const beforePut = Date.now();
    const putNever = await inst.api("PUT", `/api/shares/${slugNeverPut}`, { html: PAGE + "v2" });
    expect(putNever.status).toBe(200);
    expect(typeof putNever.json.expires_at).toBe("number");
    expect(putNever.json.expires_at).toBeGreaterThanOrEqual(beforePut + 5 * DAY);
    expect(putNever.json.expires_at).toBeLessThanOrEqual(Date.now() + 5 * DAY);

    const beforeZipPut = Date.now();
    const putFarZip = await inst.api("PUT", `/api/shares/${slugFarPut}?title=UpdatedZip`, siteZip(), inst.zipHeaders);
    expect(putFarZip.status).toBe(200);
    expect(typeof putFarZip.json.expires_at).toBe("number");
    expect(putFarZip.json.expires_at).toBeGreaterThanOrEqual(beforeZipPut + 5 * DAY);
    expect(putFarZip.json.expires_at).toBeLessThanOrEqual(Date.now() + 5 * DAY);

    const putShort = await inst.api("PUT", `/api/shares/${slugShortPut}`, { html: PAGE + "v2" });
    expect(putShort.status).toBe(200);
    expect(putShort.json.expires_at).toBe(shortKeep);

    // 2. PATCH (title / metadata-only without expires_at) clamps NULL and >5d to <=5d, while preserving 2d.
    const slugNeverPatch = await seedLegacy("legacy-never-patch", null);
    const slugFarPatch = await seedLegacy("legacy-far-patch", farFuture);
    const slugShortPatch = await seedLegacy("legacy-short-patch", shortKeep);

    const beforePatchNever = Date.now();
    const patchNever = await inst.api("PATCH", `/api/shares/${slugNeverPatch}`, { metadata: { policy: "checked" } });
    expect(patchNever.status).toBe(200);
    expect(typeof patchNever.json.expires_at).toBe("number");
    expect(patchNever.json.expires_at).toBeGreaterThanOrEqual(beforePatchNever + 5 * DAY);
    expect(patchNever.json.expires_at).toBeLessThanOrEqual(Date.now() + 5 * DAY);

    const beforePatchFar = Date.now();
    const patchFar = await inst.api("PATCH", `/api/shares/${slugFarPatch}`, { title: "clamped" });
    expect(patchFar.status).toBe(200);
    expect(typeof patchFar.json.expires_at).toBe("number");
    expect(patchFar.json.expires_at).toBeGreaterThanOrEqual(beforePatchFar + 5 * DAY);
    expect(patchFar.json.expires_at).toBeLessThanOrEqual(Date.now() + 5 * DAY);

    const patchShort = await inst.api("PATCH", `/api/shares/${slugShortPatch}`, { title: "kept-short" });
    expect(patchShort.status).toBe(200);
    expect(patchShort.json.expires_at).toBe(shortKeep);
  });
});
