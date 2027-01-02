// Where a body comes from: the second hostname (CONTENT_DOMAIN) serves bodies and nothing else, and the object that a frame's
// address names is a head start for R2, never a permission.
import { expect, test } from "vitest";
import { readConfig } from "../src/config";
import { importTicketKey, sealTicket } from "../src/ticket";
import { writeZip } from "./fixtures/zip";
import { AUD, AUTHOR, inProcess, type InProcess, TICKET_KEY, VIEWER } from "./instance";

const CONTENT = "https://content.example.com";
const frameOf = (html: string) => /<iframe[^>]* src="([^"]+)"/.exec(html)![1]!.replaceAll("&amp;", "&");
const publish = async (i: InProcess, html: string) => {
  const r = await i.api("POST", "/api/shares", { html, title: "t" });
  expect(r.status).toBe(201);
  return r.json.slug as string;
};
const open = async (i: InProcess, slug: string) => expect((await i.api("POST", `/api/shares/${slug}/visibility`, { public: true })).status).toBe(200);

test("a malformed CONTENT_DOMAIN or PRIMARY_DOMAIN stops the Instance", async () => {
  const { env } = await inProcess({ PRIMARY_DOMAIN: "gate.example.com", CONTENT_DOMAIN: "content.example.com" });
  expect(readConfig({ ...env })).toMatchObject({ primaryDomain: "gate.example.com", contentDomain: "content.example.com" });
  expect(readConfig({ ...env, PRIMARY_DOMAIN: undefined })).toBeNull();
  expect(readConfig({ ...env, CONTENT_DOMAIN: "gate.example.com" })).toBeNull();
  expect(readConfig({ ...env, CONTENT_DOMAIN: CONTENT })).toBeNull();
  expect(readConfig({ ...env, PRIMARY_DOMAIN: "bad_host" })).toBeNull();
});

test("the viewer frames bodies from the content domain, which serves nothing else", async () => {
  const i = await inProcess({ PRIMARY_DOMAIN: "gate.example.com", CONTENT_DOMAIN: "content.example.com" });
  const page = await publish(i, "<!doctype html><h1>A page</h1>");
  const site = (await i.api("POST", "/api/shares?title=Site", writeZip([{ path: "index.html", data: new TextEncoder().encode("<p>A site</p>") }]), i.zipHeaders)).json.slug as string;

  for (const [slug, text, address] of [[page, "A page", /^\/c\/[\w-]+\/raw\?o=[0-9a-f]{32}$/], [site, "A site", /^\/f\/[\w-]+\/$/]] as const) {
    const view = await i.call(`/s/${slug}`, { as: VIEWER });
    expect(view.headers.get("content-security-policy")).toContain(`frame-src 'self' ${CONTENT}`);
    const html = await view.text(), frame = frameOf(html);
    expect(html).toContain('sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"');
    expect(frame.startsWith(CONTENT)).toBe(true);
    expect(frame.slice(CONTENT.length)).toMatch(address);
    const body = await i.call(frame);
    expect([body.status, body.headers.get("cache-control"), body.headers.get("referrer-policy")]).toEqual([200, "no-store, no-transform", "no-referrer"]);
    expect(body.headers.get("content-security-policy")).toBe("sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; frame-ancestors 'self' https://gate.example.com");
    expect(await body.text()).toContain(text);
  }

  // Not even the Author's sign-in opens anything else there.
  for (const path of ["/", `/s/${page}`, `/s/${page}/raw`, `/p/${page}`, `/p/${page}/raw`, `/p/${page}/pdf`, `/p/${page}/card.jpg`, "/tokens", "/metrics", "/api/shares", `/shares/${page}/settings`]) {
    expect((await i.call(CONTENT + path, { as: AUTHOR })).status, path).toBe(404);
  }
  const robots = await i.call(`${CONTENT}/robots.txt`);
  expect([robots.status, await robots.text()]).toEqual([200, "User-agent: *\nDisallow: /\n"]);
  await open(i, page);
  expect(await (await i.call(`${CONTENT}/p/${page}/raw`)).text()).toContain("A page");

  const ticket = async (exp: number) => `${CONTENT}/c/${await sealTicket((await importTicketKey(TICKET_KEY))!, AUD, { slug: page, n: 1, email: AUTHOR, exp })}/raw`;
  expect((await i.call(await ticket(Date.now() + 60_000))).status).toBe(200);
  expect((await i.call(await ticket(Date.now() - 1000))).status).toBe(404);
});

test("the object that an address names changes nothing about the answer", async () => {
  const i = await inProcess();
  const a = await publish(i, "<p>a1</p>"), b = await publish(i, "<p>b1</p>");
  expect((await i.api("PUT", `/api/shares/${a}`, { html: "<p>a2</p>" })).status).toBe(200);
  await open(i, a);
  const [a1, a2, b1] = [[a, 1], [a, 2], [b, 1]].map(([slug, n]) => i.fake.one<{ body_key: string }>("SELECT body_key FROM versions WHERE slug = ? AND n = ?", slug!, n!).body_key.split("/")[2]!);
  let reads = 0, cancelled = 0, failing = false;
  const { BODIES } = i.env;
  i.env.BODIES = { ...BODIES, get: async (...args: Parameters<R2Bucket["get"]>) => {
    reads++;
    if (failing && reads === 1) throw new Error("R2 is down for a moment");
    const got = await BODIES.get(...args);
    if (!got) return null;
    const raw = got.body;
    const body = new ReadableStream<Uint8Array>({
      async pull(out) {
        const r = raw.getReader();
        const { done, value } = await r.read();
        r.releaseLock();
        if (done) out.close();
        else out.enqueue(value);
      },
      async cancel() {
        cancelled++;
        await raw.cancel();
      },
    });
    return { ...got, body } as R2ObjectBody;
  } };
  const read = async (path: string, init?: Parameters<InProcess["call"]>[1]) => {
    reads = 0;
    cancelled = 0;
    const r = await i.call(path, init);
    return { status: r.status, text: await r.text() };
  };

  for (const name of [a1, a2, b1, `../${b}/${b1}`, "x", "", "\0", "é".repeat(2000)]) {
    expect(await read(`/p/${a}/raw?v=1&o=${encodeURIComponent(name!)}`), name).toEqual({ status: 200, text: "<p>a1</p>" });
    if (name === a2) expect([reads, cancelled], "mismatched valid object cancels unused R2 stream").toEqual([2, 1]);
    else if (name !== a1 && name !== b1) expect(reads, `malformed o=${name} skips early R2 GET`).toBe(1);
  }
  for (const init of [{}, { as: "stranger@example.net" }]) {
    for (const path of [`/p/${b}/raw?o=${b1}`, `/s/${b}/raw?o=${b1}`]) {
      expect((await read(path, init)).status, path).toBe(404);
      if (path.startsWith("/p/")) expect(cancelled, `${path} cancels unused early R2 stream on 404`).toBe(1);
    }
    expect([(await read(`/p/${b}/raw?o=../../etc/passwd`, init)).status, reads]).toEqual([404, 0]);
  }

  // The right name costs one read, a page that the browser kept costs none, and a failed head start costs only time.
  const framed = frameOf(await (await i.call(`/p/${a}?v=1`)).text());
  expect(framed).toBe(`/p/${a}/raw?v=1&o=${a1}`);
  expect([(await read(framed)).status, reads]).toEqual([200, 1]);
  expect([(await read(framed, { headers: { "if-none-match": '"1"' } })).status, reads]).toEqual([304, 0]);
  failing = true;
  expect([await read(framed), reads]).toEqual([{ status: 200, text: "<p>a1</p>" }, 2]);
});
