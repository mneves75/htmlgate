import { afterAll, beforeAll, expect, test } from "vitest";
import { readConfig } from "../src/config";
import { UI_ASSETS } from "../src/ui/generated-assets";
import { writeZip } from "../packages/cli/src/zip";
import { AUTHOR, PAGE, startInstance, stopAccess, VIEWER, type Instance } from "./reviewer-beta10-harness";

const DAY_MS = 86_400_000;
const ceilings = [1, 5, 30, 3_650];
const instances = new Map<number, Instance>();
const htmlZip = writeZip([{ path: "index.html", data: new TextEncoder().encode(PAGE) }]);

beforeAll(async () => {
  for (const days of ceilings) {
    instances.set(days, await startInstance({ MAX_EXPIRY_DAYS: String(days), DEFAULT_VISIBILITY: "private" }));
  }
});

afterAll(async () => {
  for (const instance of instances.values()) instance.fake.sqlite.close();
  await stopAccess();
});

test.each(ceilings)("configured expiry defaults follow the ceiling at %i days", (ceiling) => {
  const instance = instances.get(ceiling)!;
  const defaults = [undefined, "0", "1", String(ceiling), String(ceiling + 1)];
  for (const expiry of defaults) {
    const parsed = readConfig({ ...instance.env, EXPIRY_DAYS: expiry });
    if (expiry === "0" || expiry === String(ceiling + 1)) {
      expect(parsed, `configured default ${expiry}`).toBeNull();
    } else {
      expect(parsed?.expiryDays).toBe(expiry === undefined ? Math.min(ceiling, 30) : Number(expiry));
      expect(parsed?.maxExpiryDays).toBe(ceiling);
    }
  }
});

const blankPolicies = ["MAX_EXPIRY_DAYS", "DEFAULT_VISIBILITY"] as const;
const blanks = ["", " ", "\t", " \n\r\t "];
test.each(blankPolicies.flatMap((field) => blanks.map((blank) => ({ field, blank }))))(
  "$field rejects an explicit blank $blank after a valid config",
  ({ field, blank }) => {
    const instance = instances.get(5)!;
    expect(readConfig(instance.env)).not.toBeNull();
    expect(readConfig({ ...instance.env, [field]: blank })).toBeNull();
    expect(readConfig(instance.env)?.defaultVisibility).toBe("private");
  },
);

const writeMethods = ["HTML PUT", "ZIP PUT", "metadata PATCH"] as const;
const legacyExpiries = ["never", "before ceiling", "after ceiling"] as const;
const expiryCases = ceilings.flatMap((ceiling) =>
  writeMethods.flatMap((method) => legacyExpiries.map((legacy) => ({ ceiling, method, legacy }))),
);

test.each(expiryCases)("$method applies a $ceiling-day ceiling to legacy expiry $legacy", async ({ ceiling, method, legacy }) => {
  const instance = instances.get(ceiling)!;
  const created = await instance.api("POST", "/api/shares", { html: PAGE, title: "Legacy Share" });
  expect(created.status).toBe(201);
  const slug = created.json.slug as string;
  const path = `/api/shares/${slug}`;
  const now = Date.now();
  const expiry = legacy === "never" ? null : now + (ceiling + (legacy === "before ceiling" ? -0.5 : 0.5)) * DAY_MS;
  instance.fake.sqlite.prepare("UPDATE shares SET expires_at = ?, expiry_set = 1 WHERE slug = ?").run(expiry, slug);

  const before = Date.now();
  const updated = method === "HTML PUT"
    ? await instance.api("PUT", path, { html: PAGE + "<p>Updated</p>" })
    : method === "ZIP PUT"
      ? await instance.api("PUT", path, htmlZip, instance.zipHeaders)
      : await instance.api("PATCH", path, { metadata: { revision: "updated" } });
  const after = Date.now();
  expect(updated.status).toBe(200);
  if (legacy === "before ceiling") {
    expect(updated.json.expires_at).toBe(expiry);
  } else {
    expect(updated.json.expires_at).toBeGreaterThanOrEqual(before + ceiling * DAY_MS);
    expect(updated.json.expires_at).toBeLessThanOrEqual(after + ceiling * DAY_MS);
  }

  const selected = await instance.api("GET", path);
  expect(selected.status).toBe(200);
  expect(selected.json.expires_at).toBe(updated.json.expires_at);
});

const cacheMethods = ["GET", "HEAD"] as const;
const nonmatchingTags = ['"past"', 'W/"past,revision"', '"past,*,revision"'];
const variantCases = cacheMethods.flatMap((method) =>
  nonmatchingTags.flatMap((other) => [false, true].flatMap((weak) =>
    [false, true].map((matchFirst) => ({ method, other, weak, matchFirst })),
  )),
);

test.each(variantCases)(
  "$method cache validation respects quotation in $other, weak=$weak and match-first=$matchFirst",
  async ({ method, other, weak, matchFirst }) => {
    const instance = instances.get(5)!;
    const path = Object.keys(UI_ASSETS).find((route) => route.endsWith(".css"));
    expect(path).toBeDefined();
    const request = (tag?: string) => instance.call(path!, {
      as: AUTHOR, method, headers: tag === undefined ? undefined : { "If-None-Match": tag },
    });
    const fresh = await request();
    expect(fresh.status).toBe(200);
    const etag = fresh.headers.get("etag");
    expect(etag).toMatch(/^"[\da-f]+"$/);
    const expectedBody = await fresh.text();
    expect(expectedBody.length > 0).toBe(method === "GET");

    const wrong = await request(`"older",\t${other}`);
    expect(wrong.status).toBe(200);
    expect(await wrong.text()).toBe(expectedBody);

    const match = weak ? `W/${etag}` : etag;
    const conditional = await request((matchFirst ? [match, other] : [other, match]).join(",\t "));
    expect(conditional.status).toBe(304);
    expect(conditional.headers.get("etag")).toBe(etag);
    expect(conditional.headers.get("cache-control")).toBe(fresh.headers.get("cache-control"));
    expect(await conditional.text()).toBe("");
  },
);

const audiences = [
  { visibility: "private", whenGated: "private", memberCanRead: false, retainedRecipient: true },
  { visibility: "restricted", whenGated: "restricted", memberCanRead: true, retainedRecipient: true },
  { visibility: "gated", whenGated: "gated", memberCanRead: true, retainedRecipient: true },
  { visibility: "public", whenGated: "gated", memberCanRead: true, retainedRecipient: false },
] as const;

test.each(audiences)("metadata edits and legacy gating preserve the $visibility Share audience", async (audience) => {
  const instance = instances.get(5)!;
  const created = await instance.api("POST", "/api/shares", { html: PAGE, title: "Audience fixture" });
  expect(created.status).toBe(201);
  const slug = created.json.slug as string;
  const path = `/api/shares/${slug}`;
  const settings = `${path}/settings`;
  const gatedRaw = `/s/${slug}/raw`;
  const publicRaw = `/p/${slug}/raw`;

  // A private Share can retain recipients set while it was restricted.
  expect((await instance.api("PATCH", settings, { visibility: "restricted", emails: [VIEWER] })).status).toBe(200);
  expect((await instance.api("PATCH", settings, { visibility: audience.visibility })).status).toBe(200);
  expect((await instance.call(publicRaw)).status).toBe(audience.visibility === "public" ? 200 : 404);

  const tags = { status: "reviewed" };
  const tagged = await instance.api("PATCH", settings, { tags });
  expect(tagged.status).toBe(200);
  expect(tagged.json.visibility).toBe(audience.visibility);
  expect((await instance.api("POST", `${path}/visibility`, { public: false })).status).toBe(200);

  const stored = await instance.api("GET", settings);
  expect(stored.status).toBe(200);
  expect(stored.json).toEqual({
    visibility: audience.whenGated,
    emails: audience.retainedRecipient ? [VIEWER] : [],
    tags,
  });
  expect((await instance.call(publicRaw)).status).toBe(404);
  expect((await instance.call(gatedRaw, { as: AUTHOR })).status).toBe(200);
  expect((await instance.call(gatedRaw, { as: VIEWER })).status).toBe(audience.memberCanRead ? 200 : 404);
});

const settingsEdits = [
  { field: "visibility", edit: { visibility: "restricted" } },
  { field: "emails", edit: { emails: [VIEWER] } },
];

test.each(settingsEdits)("Author $field edits require a revision and advance it even if the clock is behind", async ({ edit }) => {
  const instance = instances.get(5)!;
  const created = await instance.api("POST", "/api/shares", { html: PAGE, title: "Settings revision fixture" });
  expect(created.status).toBe(201);
  const slug = created.json.slug as string;
  const path = `/ui/api/shares/${slug}/settings`;
  const initialRevision = Date.UTC(2100, 0, 1);
  instance.fake.sqlite.prepare("UPDATE shares SET changed_at = ? WHERE slug = ?").run(initialRevision, slug);
  const patch = (fields: Record<string, unknown>) => instance.call(path, {
    as: AUTHOR, method: "PATCH", headers: { "Content-Type": "application/json", Origin: instance.HOST },
    body: JSON.stringify(fields),
  });

  expect((await patch(edit)).status).toBe(400);
  const revision = String(initialRevision);
  const [a, b] = await Promise.all([patch({ ...edit, expectedRevision: revision }), patch({ ...edit, expectedRevision: revision })]);
  const [saved, conflict] = [a, b].sort((left, right) => left.status - right.status);
  expect(saved?.status).toBe(200);
  expect(conflict?.status).toBe(409);
  const { revision: savedRevision, ...savedSettings } = await saved!.json() as {
    revision: string; visibility: string; emails: string[]; tags: Record<string, string>;
  };
  expect(savedRevision).toBe(String(initialRevision + 1));
  expect(await conflict!.json()).toMatchObject({ revision: savedRevision, current: savedSettings });

  const tagged = await patch({ tags: { status: "reviewed" } });
  expect(tagged.status).toBe(200);
  expect(await tagged.json()).toEqual({ ...savedSettings, revision: String(initialRevision + 2), tags: { status: "reviewed" } });
});

const conditionalRoutes = ["key", "slug"] as const;
const concurrentPairs = conditionalRoutes.flatMap((first) => conditionalRoutes.map((second) => ({ first, second })));

test.each(concurrentPairs)("a concurrent $first and $second update can consume the same revision only once", async ({ first, second }) => {
  const instance = instances.get(5)!;
  const key = `/api/shares/by-key/revision-${first}-${second}`;
  const created = await instance.api("PUT", key, { html: PAGE, title: "Revision fixture" });
  expect(created.status).toBe(201);
  const slug = created.json.slug as string;
  const bySlug = `/api/shares/${slug}`;
  const current = await instance.api("GET", bySlug);
  const etag = current.headers.get("etag");
  expect(etag).toBe(`"${slug}-v1"`);

  const outcomes = await Promise.all([first, second].map((route, index) =>
    instance.api("PUT", route === "key" ? key : bySlug, { html: `${PAGE}<p>update ${index}</p>` }, { "If-Match": etag! }),
  ));
  expect(outcomes.map(({ status }) => status).sort()).toEqual([200, 412]);
  const saved = await instance.api("GET", bySlug);
  expect(saved.headers.get("etag")).toBe(`"${slug}-v2"`);
  expect(saved.json.latest_version).toBe(2);
  const rejected = outcomes.find(({ status }) => status === 412);
  expect(rejected?.json.error).toMatchObject({ code: "precondition_failed", current_slug: slug, current_version: 2 });
});

const crawlerCases = ["Twitterbot/1.0", "WhatsApp/2.23.20.0", "GenericPreview/1.0"].flatMap((agent) =>
  [false, true].map((selectVersion) => ({ agent, selectVersion })),
);

test.each(crawlerCases)("$agent can follow a Public Share's card, explicit Version=$selectVersion", async ({ agent, selectVersion }) => {
  const instance = instances.get(5)!;
  const created = await instance.api("POST", "/api/shares", { html: PAGE, title: "Preview fixture" });
  expect(created.status).toBe(201);
  const slug = created.json.slug as string;
  const path = `/p/${slug}`;
  const headers = { "User-Agent": agent };
  const publish = (visible: boolean) => instance.api("POST", `/api/shares/${slug}/visibility`, { public: visible });

  const robots = await instance.call("/robots.txt", { headers });
  expect(robots.status).toBe(200);
  expect(await robots.text()).toBe("User-agent: *\nAllow: /p/\nDisallow: /\n");

  expect((await publish(true)).status).toBe(200);
  const page = await instance.call(selectVersion ? `${path}?v=1` : path, { headers });
  expect(page.status).toBe(200);
  const metadata = /<meta property="og:image" content="([^"]+)"/.exec(await page.text());
  expect(metadata?.[1]).toBe(`${instance.HOST}${path}/card.jpg`);

  const poster = await instance.call(new URL(metadata![1]!).pathname, { headers });
  expect(poster.status).toBe(200);
  expect(poster.headers.get("content-type")).toBe("image/jpeg");
  expect(poster.headers.get("x-content-type-options")).toBe("nosniff");
  expect(poster.headers.get("referrer-policy")).toBe("same-origin");
  expect(poster.headers.get("strict-transport-security")).toContain("max-age=31536000");
  expect(poster.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
  await poster.body?.cancel();

  expect((await publish(false)).status).toBe(200);
  expect((await instance.call(path, { headers })).status).toBe(404);
  expect((await instance.call(`${path}/card.jpg`, { headers })).status).toBe(404);
});
