// Header HTML-to-PDF export for all Share content: Gated & Public, single pages & multi-file sites,
// latest & older Versions, en & pt-BR, preserving zero-script viewer CSP, opaque sandbox isolation,
// and credential-free top-level printable URLs (no bearer ticket in printed PDF footers).
import { afterAll, describe, expect, test } from "vitest";
import { writeZip } from "../packages/cli/src/zip";
import { AUTHOR, PAGE, startInstance, stopAccess, VIEWER } from "./reviewer-beta10-harness";

afterAll(stopAccess);

const enc = new TextEncoder();

describe("header HTML-to-PDF export for all Share content", () => {
  test("viewer header includes Export PDF link (en & pt-BR) with zero script on the viewer page", async () => {
    const i = await startInstance({ ALLOWLIST: VIEWER });
    const created = await i.api("POST", "/api/shares", { html: PAGE, title: "Quarterly Report" });
    expect(created.status).toBe(201);
    const slug = created.json.slug as string;
    expect((await i.api("PUT", `/api/shares/${slug}`, { html: PAGE + "<p>v2</p>" })).status).toBe(200);
    expect((await i.api("POST", `/api/shares/${slug}/visibility`, { public: true })).status).toBe(200);

    const gatedV2 = await i.call(`/s/${slug}`, { as: VIEWER });
    expect(gatedV2.status).toBe(200);
    expect(gatedV2.headers.get("content-security-policy")).toContain("default-src 'none'");
    const gatedHtml = await gatedV2.text();
    expect(gatedHtml).toContain(`<a class="open" href="/s/${slug}/pdf?v=2" target="_blank" rel="noopener">Export PDF</a>`);
    expect(gatedHtml).not.toContain("<script");

    const publicV1 = await i.call(`/p/${slug}?v=1`);
    expect(publicV1.status).toBe(200);
    const publicHtml = await publicV1.text();
    expect(publicHtml).toContain(`<a class="open" href="/p/${slug}/pdf?v=1" target="_blank" rel="noopener">Export PDF</a>`);
    expect(publicHtml).not.toContain("<script");

    const pt = await startInstance({ LANGUAGE: "pt-BR", ALLOWLIST: VIEWER });
    const ptShare = await pt.api("POST", "/api/shares", { html: PAGE, title: "Relatório" });
    expect(ptShare.status).toBe(201);
    const ptHtml = await (await pt.call(`/s/${ptShare.json.slug}`, { as: VIEWER })).text();
    expect(ptHtml).toContain(`href="/s/${ptShare.json.slug}/pdf?v=1" target="_blank" rel="noopener">Exportar PDF</a>`);
  });

  test("single-page /pdf export injects print stylesheet + auto-print inside opaque sandbox without Unicode offset shifts", async () => {
    const i = await startInstance({ ALLOWLIST: VIEWER });
    // Includes U+0130 (Latin Capital I with Dot Above, whose .toLowerCase() changes string length!)
    // and an earlier "</body>" literal inside <script> to prove ASCII-only last-match splicing.
    const htmlDoc = `<!doctype html><html><body><h1>\u0130stanbul Report</h1><script>var s = "</body>";</script><p>Tail</p></body></html>`;
    const created = await i.api("POST", "/api/shares", { html: htmlDoc, title: "Report" });
    const slug = created.json.slug as string;

    const res = await i.call(`/s/${slug}/pdf?v=1`, { as: VIEWER });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-modals");
    expect(csp).not.toContain("allow-same-origin");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.text();
    expect(body).toContain("data-htmlgate-print");
    expect(body).not.toContain('rel="expect"');
    expect(body).toContain("window.print()");
    expect(body).toContain(`var s = "</body>";</script><p>Tail</p><style data-htmlgate-print>`);
    expect(body.endsWith("</body></html>")).toBe(true);

    // /raw must NEVER gain allow-modals or print injection
    const raw = await i.call(`/s/${slug}/raw?v=1`, { as: VIEWER });
    expect(raw.status).toBe(200);
    expect(raw.headers.get("content-security-policy")).not.toContain("allow-modals");
    expect(await raw.text()).not.toContain("data-htmlgate-print");

    // Gated Share refused on /p/:slug/pdf with identical 404 to missing Share (modulo sign-in slug)
    const leaked = await i.call(`/p/${slug}/pdf`);
    const missing = await i.call("/p/AAAAAAAAAAAA/pdf");
    expect(leaked.status).toBe(404);
    expect((await leaked.text()).replaceAll(slug, "AAAAAAAAAAAA")).toBe(await missing.text());

    // Making it Public opens /p/:slug/pdf without Access sign-in
    expect((await i.api("POST", `/api/shares/${slug}/visibility`, { public: true })).status).toBe(200);
    const pub = await i.call(`/p/${slug}/pdf?v=1`);
    expect(pub.status).toBe(200);
    expect(pub.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(await pub.text()).toContain("window.print()");

    // Fragment HTML without </body> or </html> still receives the print helper
    const frag = await i.api("POST", "/api/shares", { html: "<h1>Fragment</h1><p>No body tag</p>", title: "Frag" });
    const fragPdf = await i.call(`/s/${frag.json.slug}/pdf`, { as: AUTHOR });
    expect(fragPdf.status).toBe(200);
    expect(await fragPdf.text()).toContain("window.print()");
  });

  test("only the single-page print view waits for streamed table rows before first paint", async () => {
    const i = await startInstance({ ALLOWLIST: VIEWER });
    const html = '<!doctype html><html><head><title>Report</title></head><body><TABLE><tr><td>1</td></tr></TABLE></body></html>';
    const created = await i.api("POST", "/api/shares", { html, title: "Report" });
    const path = `/s/${created.json.slug}`;
    const print = await (await i.call(path + "/pdf", { as: VIEWER })).text();
    expect(print).toContain('<head><link rel="expect" href="#htmlgate-print-ready" blocking="render">');
    expect(print.indexOf('id="htmlgate-print-ready"')).toBeGreaterThan(print.indexOf("</TABLE>"));
    expect(await (await i.call(path + "/raw", { as: VIEWER })).text()).toBe(html);
  });

  test("multi-file sites export PDF directly at /(s|p)/:slug/pdf with <base href> so no ticket enters the top-level URL", async () => {
    const i = await startInstance({ ALLOWLIST: VIEWER });
    const zip = writeZip([
      { path: "index.html", data: enc.encode('<!doctype html><!-- <head> fake comment --><html data-x="<head>"><head><link rel=stylesheet href=app.css></head><body><h1>Site</h1><a href=other.html>More</a></body></html>') },
      { path: "app.css", data: enc.encode("body { color: navy; }") },
      { path: "app.js", data: enc.encode("console.log('ok');") },
    ]);
    const created = await i.api("POST", "/api/shares?title=SiteReport", zip, i.zipHeaders);
    expect(created.status).toBe(201);
    const slug = created.json.slug as string;

    // Gated site /s/:slug/pdf responds 200 directly (NO 303 redirect to /f/<ticket>!)
    const gatedPdf = await i.call(`/s/${slug}/pdf?v=1`, { as: VIEWER });
    expect(gatedPdf.status).toBe(200);
    expect(gatedPdf.headers.get("location")).toBeNull();
    expect(gatedPdf.headers.get("content-security-policy")).toContain("allow-modals");
    expect(gatedPdf.headers.get("content-security-policy")).not.toContain("allow-same-origin");
    expect(gatedPdf.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(gatedPdf.headers.get("referrer-policy")).toBe("no-referrer");
    const gatedBody = await gatedPdf.text();
    const baseMatch = /<head><base data-htmlgate-base href="(\/f\/[A-Za-z0-9_-]+\/)">/.exec(gatedBody);
    expect(baseMatch).not.toBeNull();
    // Commented or quoted-attribute <head> before the real <head> must NOT trap the <base> tag!
    expect(gatedBody).toContain('<!-- <head> fake comment --><html data-x="<head>"><head><base data-htmlgate-base href="');
    expect(gatedBody).toContain("cleanBase()");
    expect(gatedBody).toContain("window.print()");

    // Subresources resolve cleanly via the injected <base href> and NEVER gain allow-modals even with ?htmlgate_print=1
    const ticketBase = baseMatch![1]!;
    const cssRes = await i.call(`${ticketBase}app.css`);
    expect(cssRes.status).toBe(200);
    expect(cssRes.headers.get("content-security-policy")).not.toContain("allow-modals");
    expect(await cssRes.text()).toBe("body { color: navy; }");

    const ticketHtml = await i.call(`${ticketBase}?htmlgate_print=1`);
    expect(ticketHtml.status).toBe(200);
    expect(ticketHtml.headers.get("content-security-policy")).not.toContain("allow-modals");
    expect(await ticketHtml.text()).not.toContain("data-htmlgate-print");

    // Public site /p/:slug/pdf responds 200 directly with <base href="/p/:slug/1/">
    expect((await i.api("POST", `/api/shares/${slug}/visibility`, { public: true })).status).toBe(200);
    const pubPdf = await i.call(`/p/${slug}/pdf`);
    expect(pubPdf.status).toBe(200);
    expect(pubPdf.headers.get("location")).toBeNull();
    expect(pubPdf.headers.get("content-security-policy")).toContain("allow-modals");
    expect(pubPdf.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    const pubBody = await pubPdf.text();
    expect(pubBody).toContain(`<head><base data-htmlgate-base href="/p/${slug}/1/">`);
    expect(pubBody).toContain("window.print()");

    // Site with no <head> and a <head> literal inside <script> must place <base> at top, never inside <script>!
    const noHeadZip = writeZip([
      { path: "index.html", data: enc.encode('<!doctype html><script>const x = "<head>";</script><h1>NoHead</h1>') },
    ]);
    const noHeadShare = await i.api("POST", "/api/shares?title=NoHead", noHeadZip, i.zipHeaders);
    expect(noHeadShare.status).toBe(201);
    const noHeadPdf = await (await i.call(`/s/${noHeadShare.json.slug}/pdf`, { as: AUTHOR })).text();
    expect(noHeadPdf).toMatch(/^<!doctype html><base data-htmlgate-base href="\/f\/[A-Za-z0-9_-]+\/"><script>const x = "<head>";<\/script>/);

    // Public site HTML at /p/:slug/1/ NEVER gains allow-modals even if ?htmlgate_print=1 is passed
    const normalEntry = await i.call(`/p/${slug}/1/?htmlgate_print=1`);
    expect(normalEntry.status).toBe(200);
    expect(normalEntry.headers.get("content-security-policy")).not.toContain("allow-modals");
    expect(await normalEntry.text()).not.toContain("data-htmlgate-print");
  });

  test("deleted, expired, invalid-version, and non-GET /pdf requests return 404 and do not inflate view counts", async () => {
    const i = await startInstance({ ALLOWLIST: VIEWER });
    const created = await i.api("POST", "/api/shares", { html: PAGE, title: "Ephemeral" });
    const slug = created.json.slug as string;

    expect((await i.call(`/s/${slug}/pdf`, { as: VIEWER, headers: { "sec-fetch-dest": "document" } })).status).toBe(200);
    expect(i.fake.rows("SELECT * FROM share_views WHERE slug = ?", slug)).toEqual([]);

    expect((await i.call(`/s/${slug}/pdf`, { method: "POST", as: AUTHOR })).status).toBe(404);
    expect((await i.call(`/p/${slug}/pdf`, { method: "POST" })).status).toBe(404);
    expect((await i.call(`/s/${slug}/pdf?v=99`, { as: AUTHOR })).status).toBe(404);

    expect((await i.api("DELETE", `/api/shares/${slug}`)).status).toBe(204);
    expect((await i.call(`/s/${slug}/pdf`, { as: AUTHOR })).status).toBe(404);
  });
});
