// Erasing a Share for good: the one hard delete, for a request to erase someone's data. Only the Author, signed in,
// from this Instance's own page; every Version, the Share's record and its bodies in R2 go, and the hourly cleanup
// finishes the bodies if R2 fails at the time. An erase in the middle of a publish is in formal/Publish.tla.
import { describe, expect, test } from "vitest";
import { writeZip } from "./fixtures/zip";
import { AUTHOR, inProcess, type InProcess, PAGE, VIEWER } from "./instance";

const FORM = { "content-type": "application/x-www-form-urlencoded" };
const GONE = { share: 0, versions: 0, trash: 0, objects: 0 };
const whole = (versions: number) => ({ share: 1, versions, trash: 0, objects: versions });

/** A Share, and what the Instance still holds of it: its record, its Versions, its bodies in line to be deleted, and those in R2. */
async function publish(i: InProcess, versions = 1) {
  const { slug } = (await i.api("POST", "/api/shares", { html: PAGE, title: "Report on <someone>" })).json as { slug: string };
  for (let n = 2; n <= versions; n++) expect((await i.api("PUT", `/api/shares/${slug}`, { html: PAGE + n })).status).toBe(200);
  const count = (from: string, value: string) => i.fake.one<{ n: number }>(`SELECT COUNT(*) AS n FROM ${from} ?`, value).n;
  const left = () => ({
    share: count("shares WHERE slug =", slug), versions: count("versions WHERE slug =", slug), trash: count("trash WHERE body_key LIKE", `bodies/${slug}/%`),
    objects: [...i.fake.objects.keys()].filter((key) => key.startsWith(`bodies/${slug}/`)).length,
  });
  return { slug, left, orphan: () => i.fake.bucket.put(`bodies/${slug}/orphan`, "an upload no Version names") };
}

/** An erase as a Share's own page sends it. */
const erase = (i: InProcess, share: string, { as = AUTHOR, headers = { origin: i.HOST }, confirm = "1" }: { as?: string; headers?: Record<string, string>; confirm?: string } = {}) =>
  i.call("/erase", { method: "POST", as, headers: { ...FORM, ...headers }, body: new URLSearchParams({ share, confirm }).toString() });
const read = async (i: InProcess, path: string, as?: string) => (await i.call(path, { as })).text();

describe("the Author erases a Share for good", () => {
  test("from its page: every Version, a site's too, the record and the bodies go at once, and its links answer as if it had never been", async () => {
    const i = await inProcess();
    const { slug, left } = await publish(i, 2);
    const zip = writeZip([{ path: "index.html", data: new TextEncoder().encode(PAGE) }]);
    expect((await i.api("PUT", `/api/shares/${slug}?title=Site`, zip, i.zipHeaders)).status).toBe(200);
    expect(left()).toEqual(whole(3));
    // More bodies due before its own than one cleanup deletes.
    for (let n = 0; n < 600; n++) i.fake.sqlite.prepare("INSERT INTO trash (body_key, size, due_at) VALUES (?, 1, 1)").run(`backlog-${n}`);

    const page = await read(i, `/s/${slug}`, AUTHOR);
    expect(page).toContain('<form method="post" action="/erase#erase">');
    expect(page).toContain(`<input type="hidden" name="share" value="${slug}"><input type="hidden" name="confirm" value="1">`);
    const r = await erase(i, slug);
    expect([r.status, r.headers.get("location")]).toEqual([303, `/?erased=${slug}#top`]);
    expect(left()).toEqual(GONE);
    expect(await read(i, `/s/${slug}`, AUTHOR)).toBe(await read(i, "/s/AAAAAAAAAAAA", AUTHOR));
    expect((await i.api("GET", `/api/shares/${slug}`)).status).toBe(404);
    expect(await read(i, `/?erased=${slug}`, AUTHOR)).toContain(`<code>${slug}</code> is no longer available.`);
  });

  test("from the home, by any link to it or its slug: first it says which Share that is, then it erases it, even one already deleted", async () => {
    const i = await inProcess();
    expect(await read(i, "/", AUTHOR)).toMatch(/<form method="post" action="\/erase#erase"[^]*name="share"/);
    for (const link of [(s: string) => `${i.HOST}/s/${s}`, (s: string) => `${i.HOST}/p/${s}/raw?v=1`, (s: string) => ` ${s} `]) {
      const { slug, left } = await publish(i);
      for (const confirm of ["", "0", "true", "11"]) {
        const asked = await erase(i, link(slug), { confirm });
        const body = await asked.text();
        expect(asked.status, confirm).toBe(200);
        expect(body).toContain("<strong>Report on &lt;someone&gt;</strong>");
        expect(body).toContain(`<input type="hidden" name="share" value="${slug}"><input type="hidden" name="confirm" value="1">`);
      }
      expect((await i.api("DELETE", `/api/shares/${slug}`)).status).toBe(204);
      expect(left(), "nothing is erased before the answer, and a deleted Share keeps its bodies").toEqual(whole(1));
      expect((await erase(i, link(slug))).status, link(slug)).toBe(303);
      expect(left()).toEqual(GONE);
    }
  });

  test("a link never makes the home say that a live Share was erased, nor repeat anything else in it", async () => {
    const i = await inProcess();
    const { slug } = await publish(i);
    for (const erased of [slug, "//evil.com", "<img>"]) {
      const r = await i.call(`/?${new URLSearchParams({ erased })}`, { as: AUTHOR });
      const body = await r.text();
      expect([r.status, body.includes("is no longer available"), erased !== slug && body.includes(erased)], erased).toEqual([200, false, false]);
    }
  });

  test("an expired Share, purged or not, and one whose purge met an R2 outage, can still be erased", async () => {
    const i = await inProcess();
    const expire = (slug: string) => i.fake.sqlite.prepare("UPDATE shares SET expires_at = 1 WHERE slug = ?").run(slug);
    const [due, purged, stuck] = [await publish(i, 2), await publish(i), await publish(i, 2)];
    expire(purged.slug);
    await i.cron();
    expire(stuck.slug);
    i.fake.hooks.failBucketDelete = true;
    await i.cron().catch(() => undefined);
    i.fake.hooks.failBucketDelete = false;
    expect(stuck.left()).toEqual({ share: 1, versions: 0, trash: 2, objects: 2 });
    expire(due.slug);
    for (const { slug, left } of [due, purged, stuck]) {
      expect((await i.call(`/s/${slug}`, { as: AUTHOR })).status).toBe(404);
      expect((await erase(i, slug)).status).toBe(303);
      expect(left()).toEqual(GONE);
    }
  });

  test("bodies that no Version names go too, through every page of R2's list, and nothing of another Share", async () => {
    const i = await inProcess();
    const [mine, other] = [await publish(i), await publish(i)];
    for (let n = 0; n < 5; n++) await i.fake.bucket.put(`bodies/${mine.slug}/orphan${n}`, "late");
    let pages = 0;
    (i.fake.bucket as unknown as { list: (o?: { prefix?: string; cursor?: string }) => Promise<unknown> }).list = async (o = {}) => {
      if (++pages > 20) throw new Error("the same page again and again");
      const all = [...i.fake.objects.keys()].filter((k) => k.startsWith(o.prefix ?? "") && (o.cursor === undefined || k > o.cursor)).sort();
      const some = all.slice(0, 2);
      return { objects: some.map((key) => ({ key, size: i.fake.objects.get(key)!.length })), truncated: all.length > 2, cursor: some.at(-1) };
    };
    expect((await erase(i, mine.slug)).status).toBe(303);
    expect(pages).toBeGreaterThanOrEqual(3);
    expect([mine.left(), other.left()]).toEqual([GONE, whole(1)]);
  });

  test("the bodies of an Instance older than 0.1.0-beta.2 go too, and erasing works once the Operator dropped that table", async () => {
    const i = await inProcess();
    const { slug } = await publish(i);
    for (const of of [slug, "KEEPKEEPKEEP"]) i.fake.sqlite.prepare("INSERT INTO versions_d1_legacy (slug, n, body, size, created_at, token_id) VALUES (?, 1, 'old body', 8, 1, 'x')").run(of);
    expect((await erase(i, slug)).status).toBe(303);
    expect(i.fake.rows("SELECT slug FROM versions_d1_legacy")).toEqual([{ slug: "KEEPKEEPKEEP" }]);
    i.fake.sqlite.exec("DROP TABLE versions_d1_legacy");
    const next = await publish(i);
    expect((await erase(i, next.slug)).status).toBe(303);
    expect(next.left()).toEqual(GONE);
  });

  test("with R2 down, the record still goes at once and the hourly cleanup deletes the bodies", async () => {
    const i = await inProcess();
    const { slug, left, orphan } = await publish(i, 2);
    await orphan();
    i.fake.hooks.failBucketDelete = true;
    expect((await erase(i, slug)).status).toBe(303);
    expect(left()).toEqual({ share: 0, versions: 0, trash: 2, objects: 3 });
    i.fake.hooks.failBucketDelete = false;
    await i.cron();
    expect(left()).toEqual(GONE);
  });
});

describe("nobody else erases, and nothing else is erased", () => {
  test("a reader, someone signed out, a token and a request from another site erase nothing", async () => {
    const i = await inProcess();
    const { slug, left } = await publish(i);
    // A reader gets the same not-found as for any path they cannot use.
    const reader = await erase(i, slug, { as: VIEWER });
    expect([reader.status, await reader.text()]).toEqual([404, await read(i, "/nothing-here", VIEWER)]);
    expect((await erase(i, slug, { as: "" })).status).toBe(404);
    expect((await erase(i, slug, { as: "", headers: { origin: i.HOST, authorization: `Bearer ${i.token}` } })).status).toBe(404);
    for (const headers of [{ origin: i.HOST, "sec-fetch-site": "cross-site" }, { origin: "https://evil.example" }] as Record<string, string>[]) {
      const r = await erase(i, slug, { headers });
      expect([r.status, await r.text()], JSON.stringify(headers)).toEqual([403, expect.stringContaining("did not come from this Instance")]);
    }
    for (const [method, path] of [["GET", "/erase"], ["PUT", "/erase"], ["DELETE", "/erase"], ["POST", "/erase/"], ["POST", "/Erase"]] as const) {
      const r = await i.call(path, { method, as: AUTHOR, headers: { ...FORM, origin: i.HOST }, ...(method === "GET" ? {} : { body: `share=${slug}&confirm=1` }) });
      expect(r.status, `${method} ${path}`).toBe(404);
    }
    expect(left()).toEqual(whole(1));
  });

  test("only the Author's own pages show the control", async () => {
    const i = await inProcess();
    const { slug } = await publish(i);
    expect((await i.api("POST", `/api/shares/${slug}/visibility`, { public: true })).status).toBe(200);
    for (const [path, as, shown] of [[`/s/${slug}`, AUTHOR, true], ["/", AUTHOR, true], [`/s/${slug}`, VIEWER, false], [`/p/${slug}`, "", false], [`/p/${slug}`, AUTHOR, false], ["/", VIEWER, false]] as const) {
      expect((await read(i, path, as)).includes('action="/erase'), `${path} ${as}`).toBe(shown);
    }
  });

  test("an unknown, malformed or oversized request erases nothing and says why", async () => {
    const i = await inProcess();
    const { slug, left } = await publish(i);
    for (const share of ["", "not a slug", `${slug}x`, `${i.HOST}/tokens`, `/s/${slug}/extra`, `javascript:/s/${slug}`, `https://x/s/${slug} and more`, "a".repeat(3000)]) {
      const r = await erase(i, share);
      expect([r.status, await r.text()], share).toEqual([400, expect.stringContaining("12-character slug")]);
    }
    const unknown = await erase(i, "AAAAAAAAAAAA");
    expect([unknown.status, await unknown.text()]).toEqual([404, expect.stringContaining("No Share with that link or slug")]);
    expect((await i.call("/erase", { method: "POST", as: AUTHOR, headers: { ...FORM, origin: i.HOST }, body: `share=${slug}&confirm=1&pad=${"x".repeat(5000)}` })).status).toBe(413);
    expect(left()).toEqual(whole(1));
  });

  test("another Author's Share on the same database is neither named nor erased", async () => {
    const i = await inProcess();
    const { slug, left } = await publish(i);
    i.fake.sqlite.prepare("UPDATE shares SET author = 'someone@else.example' WHERE slug = ?").run(slug);
    for (const confirm of ["", "1"]) {
      const r = await erase(i, slug, { confirm });
      expect([r.status, (await r.text()).includes("Report on")]).toEqual([404, false]);
    }
    // The erase refuses it on its own, also when the lookup before it did not.
    expect(await i.store.eraseShare(AUTHOR, slug, Date.now())).toBe("not-found");
    expect(left()).toEqual(whole(1));
  });

  test("a sign-in from before revoke-all, or whose time is no real instant, erases nothing; one from after it does", async () => {
    const i = await inProcess();
    const { slug, left, orphan } = await publish(i, 2);
    const now = Date.now();
    const sweeps = () => i.fake.rows("SELECT slug FROM erase_sweeps");
    // revoke-all ran a minute after the sign-in of these requests.
    i.fake.sqlite.prepare("INSERT INTO revocations (id, at) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET at = excluded.at").run(now + 60_000);
    const stale = await erase(i, slug);
    expect([stale.status, await stale.text()]).toEqual([403, expect.stringContaining("revoked after you signed in")]);
    for (const at of [0, -1, now, Infinity, -Infinity, NaN]) {
      expect((await i.store.eraseTarget(AUTHOR, slug, at)).stale, String(at)).toBe(true);
      expect(await i.store.saveSettings(AUTHOR, slug, { tags: {} }, now + 120_000, at, ""), String(at)).toEqual({ status: "stale" });
      expect(await i.store.createToken("fencedtoken1", AUTHOR, "t", "digest", now + 120_000, at), String(at)).toBeNull();
      expect(await i.store.revokeTokenFromSignIn(AUTHOR, "fencedtoken1", now + 120_000, at), String(at)).toBe("stale-sign-in");
      expect(await i.store.eraseShare(AUTHOR, slug, at), String(at)).toBe("stale-sign-in");
    }
    expect([left(), sweeps()]).toEqual([whole(2), []]);

    expect(await i.store.eraseShare(AUTHOR, slug, now + 60_001)).toBe("erased");
    expect(left()).toEqual({ share: 0, versions: 0, trash: 2, objects: 2 });
    // What the answer leaves undone is on record, for the hourly cleanup.
    expect(sweeps()).toEqual([{ slug }]);
    await orphan();
    expect(await i.store.drainEraseSweeps()).toBe(1);
    expect([left(), sweeps()]).toEqual([GONE, []]);
  });
});
