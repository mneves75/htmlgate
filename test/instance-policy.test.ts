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
    const badVis = await startInstance({ DEFAULT_VISIBILITY: "public" });
    expect((await badVis.call("/api/onboard")).status).toBe(503);
  });
});
