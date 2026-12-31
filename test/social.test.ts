// The card a shared link unfurls to. X and WhatsApp read it from the HTML before any script, and they fetch the page
// without a session: so it exists on a Public Share's page, which Cloudflare Access lets through, and not on a Gated
// one, which stays behind the gate. The image is the Instance's own poster, served from a path Access marks public.
import { expect, test } from "vitest";
// @ts-expect-error plain JavaScript module
import { accessApp } from "../scripts/setup.mjs";
import { viewerPage } from "../src/pages";
import { AUTHOR, inProcess, PAGE } from "./instance";

const card = (html: string) => Object.fromEntries([...html.matchAll(/<meta (?:property|name)="((?:og|twitter):[^"]+)" content="([^"]*)"/g)].map((m) => [m[1]!, m[2]!]));

test("a Public Share's page has a large-image card with its own words, escaped, and a Gated one has none", async () => {
  const { api, call, HOST } = await inProcess();
  const share = async (title: string, description?: string) => (await api("POST", "/api/shares", { html: PAGE, title, description })).json.slug as string;
  const slug = await share('Report <img src=x onerror="alert(1)"> & co', 'Stop "><script>alert(1)</script> now');
  for (const path of [`/s/${slug}`, `/p/${slug}`]) expect(await (await call(path, { as: AUTHOR })).text(), path).not.toMatch(/property="og:|name="twitter:/);

  await api("POST", `/api/shares/${slug}/visibility`, { public: true });
  const html = await (await call(`/p/${slug}`)).text();
  const url = `${HOST}/p/${slug}`;
  expect(card(html)).toMatchObject({
    "twitter:card": "summary_large_image", "og:url": url, "og:image": `${url}/card.jpg`, "twitter:image": `${url}/card.jpg`,
    "og:image:type": "image/jpeg", "og:image:width": "1600", "og:image:height": "900", "og:image:alt": expect.stringMatching(/./),
    "og:title": "Report &lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; co", "og:description": "Stop &quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt; now",
  });
  // A card is not an invitation to index the page.
  expect(html).toContain('<meta name="robots" content="noindex, nofollow">');

  const plain = await share("No description");
  await api("POST", `/api/shares/${plain}/visibility`, { public: true });
  expect(card(await (await call(`/p/${plain}`)).text())["og:description"]).toContain("htmlgate");
});

// The Store already refuses a Gated Share at /p/. This is the page's own guard.
test("the card needs the public flag, not just the public path", () => {
  const share = { slug: "AAAAAAAAAAAA", title: "Still gated", description: null, read_scope: null, updated_at: 0, expires_at: null, latest_version: 1 };
  const shown = (open: number) => viewerPage("en", { prefix: "p", share: { ...share, public: open }, n: 1, versions: [1], origin: "https://instance.example", frame: "/p/AAAAAAAAAAAA/raw?v=1" }).body;
  expect(card(shown(0))).toEqual({});
  expect(card(shown(1))["twitter:card"]).toBe("summary_large_image");
});

test("the image is a JPEG that anyone may fetch and keep, for a Public Share only", async () => {
  const { api, call } = await inProcess();
  const { slug } = (await api("POST", "/api/shares", { html: PAGE, title: "t" })).json;
  for (const path of [`/p/${slug}/card.jpg`, "/p/ZZZZZZZZZZZZ/card.jpg"]) expect((await call(path)).status, path).toBe(404);
  await api("POST", `/api/shares/${slug}/visibility`, { public: true });
  const res = await call(`/p/${slug}/card.jpg`), head = await call(`/p/${slug}/card.jpg`, { method: "HEAD" });
  const kept = ["content-type", "cache-control", "x-content-type-options", "strict-transport-security", "referrer-policy"];
  for (const r of [res, head]) expect([r.status, ...kept.map((name) => r.headers.get(name))]).toEqual([200, "image/jpeg", expect.stringContaining("immutable"), "nosniff", "max-age=31536000", "same-origin"]);
  const bytes = new Uint8Array(await res.arrayBuffer());
  expect([...bytes.slice(0, 2), ...bytes.slice(-2)], "a whole JPEG").toEqual([0xff, 0xd8, 0xff, 0xd9]);
  // It needs no exception of its own in Access: it is under /p/, which setup leaves open.
  const app = accessApp({ name: "an-instance", author: "me@example.com", allowlist: ["me@example.com"] }, "w123") as { destinations: { overrides: { path_pattern: string }[] }[] };
  expect(app.destinations[0]!.overrides.map((o) => o.path_pattern)).toContain("/p/*");
});
