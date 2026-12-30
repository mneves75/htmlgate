// The print view ("Export PDF"): a Share's document as it is, with a helper after it that opens the print dialog. It is a page
// of its own and not a frame, so neither its address nor what ends up on paper may hold a ticket.
import { expect, test } from "vitest";
import { writeZip } from "./fixtures/zip";
import { base, mintToken, signedIn } from "./helpers";
import { AUTHOR, inProcess, VIEWER } from "./instance";
import { newPage } from "./pw";

const enc = new TextEncoder();
const site = (html: string) => writeZip([{ path: "index.html", data: enc.encode(html) }, { path: "app.css", data: enc.encode("p{color:navy}") }]);

test("is the page as it is and then the helper, in a sandbox that may open a dialog; the page itself has neither", async () => {
  const { api, call } = await inProcess();
  const doc = '<!doctype html><html><body><h1>\u0130stanbul</h1><script>var s = "</body>";</script><p>Tail</p></body></html>';
  const { slug } = (await api("POST", "/api/shares", { html: doc, title: "Report" })).json;
  await api("PUT", `/api/shares/${slug}`, { html: "<h1>Fragment</h1>" });
  expect(await (await call(`/s/${slug}?v=1`, { as: VIEWER })).text()).toContain(`<a class="open" href="/s/${slug}/pdf?v=1" target="_blank" rel="noopener">Export PDF</a>`);

  const print = await call(`/s/${slug}/pdf?v=1`, { as: VIEWER });
  expect(["content-type", "content-security-policy", "referrer-policy", "cache-control"].map((name) => print.headers.get(name))).toEqual([
    "text/html; charset=utf-8", "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-modals; frame-ancestors 'none'", "no-referrer", "no-store, no-transform",
  ]);
  const body = await print.text();
  expect(body.slice(0, doc.length)).toBe(doc);
  expect(body.slice(doc.length)).toMatch(/^<style data-htmlgate-print>.*window\.print\(\).*<\/script>$/s);
  expect(await (await call(`/s/${slug}/pdf`, { as: VIEWER })).text()).toMatch(/^<h1>Fragment<\/h1><style data-htmlgate-print>/);

  const raw = await call(`/s/${slug}/raw?v=1`, { as: VIEWER });
  expect(raw.headers.get("content-security-policy")).not.toContain("allow-modals");
  expect(await raw.text()).toBe(doc);
  for (const [path, method] of [[`/s/${slug}/pdf`, "POST"], [`/s/${slug}/pdf?v=99`, "GET"]] as const) expect((await call(path, { as: VIEWER, method })).status, path).toBe(404);
});

test("waits for the whole of a table before it paints", async () => {
  const { api, call } = await inProcess();
  const { slug } = (await api("POST", "/api/shares", { html: "<!doctype html><html><head><title>t</title></head><body><TABLE><tr><td>1</td></tr></TABLE></body></html>", title: "t" })).json;
  const print = await (await call(`/s/${slug}/pdf`, { as: VIEWER })).text();
  expect(print).toContain('<head><link rel="expect" href="#htmlgate-print-ready" blocking="render">');
  expect(print.indexOf('id="htmlgate-print-ready"')).toBeGreaterThan(print.indexOf("</TABLE>"));
});

test("of a site finds the site's files through a base that comes first in its head, wherever that is", async () => {
  const { api, call, zipHeaders } = await inProcess();
  for (const [before, after] of [
    ['<!doctype html><!-- <head> --><html data-x="<head>"><head>', "<link rel=stylesheet href=app.css></head><body><h1>Site</h1></body></html>"],
    ["<!doctype html>", '<script>const x = "<head>";</script><h1>No head</h1>'],
  ] as const) {
    const { slug } = (await api("POST", "/api/shares?title=Site", site(before + after), zipHeaders)).json;
    const print = await call(`/s/${slug}/pdf?v=1`, { as: VIEWER });
    expect([print.status, print.headers.get("location")]).toEqual([200, null]);
    const [, head, ticket, rest] = /^(.*)<base data-htmlgate-base href="(\/f\/[\w-]+\/)">(.*)<style data-htmlgate-print>/s.exec(await print.text()) ?? [];
    expect([head, rest]).toEqual([before, after]);
    const css = await call(`${ticket}app.css`), entry = await call(ticket!);
    expect([await css.text(), await entry.text()]).toEqual(["p{color:navy}", before + after]);
    for (const file of [css, entry]) expect(file.headers.get("content-security-policy")).not.toContain("allow-modals");
    await api("POST", `/api/shares/${slug}/visibility`, { public: true });
    expect(await (await call(`/p/${slug}/pdf`)).text()).toContain(`${before}<base data-htmlgate-base href="/p/${slug}/1/">${after}`);
  }
});

test("puts no ticket on paper: when the dialog opens, no link leads through one", async () => {
  const html = `<!doctype html><a href="other.html">relative</a> <a id="made">made by a script</a> <a href="https://example.com/">elsewhere</a>
    <script>document.querySelector("#made").href = new URL("other.html", document.baseURI)</script>`;
  const made = await fetch(`${base}/api/shares?title=Site`, { method: "POST", headers: { authorization: `Bearer ${await mintToken("print")}`, "content-type": "application/zip" }, body: site(html) });
  const { slug } = await made.json<{ slug: string }>();
  const page = await newPage(await signedIn(AUTHOR));
  await page.addInitScript("window.print = () => { document.title = 'printed' }");
  await page.goto(`${base}/s/${slug}/pdf`);
  await expect.poll(() => page.title()).toBe("printed");
  expect(await page.evaluate("[...document.querySelectorAll('a')].map((a) => a.href)")).toEqual([`${base}/s/${slug}/other.html`, "", "https://example.com/"]);
});
