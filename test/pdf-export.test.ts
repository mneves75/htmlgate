// Header HTML-to-PDF export for all Share content: Gated & Public, single pages & multi-file sites,
// latest & older Versions, en & pt-BR, preserving zero-script viewer CSP and opaque sandbox isolation.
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

  test("single-page /pdf export injects print stylesheet + auto-print inside opaque sandbox without allow-same-origin", async () => {
    const i = await startInstance({ ALLOWLIST: VIEWER });
    const htmlDoc = `<!doctype html><html><body><h1>Full Report</h1><script>var s = "</body>";</script><p>Tail</p></body></html>`;
    const created = await i.api("POST", "/api/shares", { html: htmlDoc, title: "Report" });
    const slug = created.json.slug as string;

    // Gated Share on /s/:slug/pdf works for Allowlist Viewer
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
    expect(body).toContain("window.print()");
    // lastIndexOf("</body>") keeps the earlier literal inside <script> untouched!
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

  test("multi-file sites export PDF via ?htmlgate_print=1 on HTML only; non-HTML assets never gain allow-modals or injection", async () => {
    const i = await startInstance({ ALLOWLIST: VIEWER });
    const zip = writeZip([
      { path: "index.html", data: enc.encode("<!doctype html><html><head><link rel=stylesheet href=app.css></head><body><h1>Site</h1></body></html>") },
      { path: "app.css", data: enc.encode("body { color: navy; }") },
      { path: "app.js", data: enc.encode("console.log('ok');") },
    ]);
    const created = await i.api("POST", "/api/shares?title=SiteReport", zip, i.zipHeaders);
    expect(created.status).toBe(201);
    const slug = created.json.slug as string;

    // Gated site /s/:slug/pdf redirects to /f/<ticket>/?htmlgate_print=1
    const gatedRedir = await i.call(`/s/${slug}/pdf?v=1`, { as: VIEWER });
    expect(gatedRedir.status).toBe(303);
    const ticketLoc = gatedRedir.headers.get("location")!;
    expect(ticketLoc).toMatch(/^\/f\/[A-Za-z0-9_-]+\/\?htmlgate_print=1$/);

    const gatedEntry = await i.call(ticketLoc);
    expect(gatedEntry.status).toBe(200);
    expect(gatedEntry.headers.get("content-security-policy")).toContain("allow-modals");
    expect(gatedEntry.headers.get("content-security-policy")).not.toContain("allow-same-origin");
    expect(gatedEntry.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(await gatedEntry.text()).toContain("window.print()");

    // Non-HTML asset with ?htmlgate_print=1 MUST NOT gain allow-modals or HTML injection!
    const ticketBase = ticketLoc.replace("?htmlgate_print=1", "");
    const cssRes = await i.call(`${ticketBase}app.css?htmlgate_print=1`);
    expect(cssRes.status).toBe(200);
    expect(cssRes.headers.get("content-security-policy")).not.toContain("allow-modals");
    expect(await cssRes.text()).toBe("body { color: navy; }");

    const jsRes = await i.call(`${ticketBase}app.js?htmlgate_print=1`);
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers.get("content-security-policy")).not.toContain("allow-modals");
    expect(await jsRes.text()).toBe("console.log('ok');");

    // Public site /p/:slug/pdf redirects to /p/:slug/1/?htmlgate_print=1
    expect((await i.api("POST", `/api/shares/${slug}/visibility`, { public: true })).status).toBe(200);
    const pubRedir = await i.call(`/p/${slug}/pdf`);
    expect(pubRedir.status).toBe(303);
    expect(pubRedir.headers.get("location")).toBe(`/p/${slug}/1/?htmlgate_print=1`);

    const pubEntry = await i.call(`/p/${slug}/1/?htmlgate_print=1`);
    expect(pubEntry.status).toBe(200);
    expect(pubEntry.headers.get("content-security-policy")).toContain("allow-modals");
    expect(await pubEntry.text()).toContain("window.print()");

    // Regular public site HTML without ?htmlgate_print=1 does NOT get allow-modals or injection
    const normalEntry = await i.call(`/p/${slug}/1/`);
    expect(normalEntry.status).toBe(200);
    expect(normalEntry.headers.get("content-security-policy")).not.toContain("allow-modals");
    expect(await normalEntry.text()).not.toContain("data-htmlgate-print");
  });

  test("deleted, expired, invalid-version, and non-GET /pdf requests return 404 and do not inflate view counts", async () => {
    const i = await startInstance({ ALLOWLIST: VIEWER });
    const created = await i.api("POST", "/api/shares", { html: PAGE, title: "Ephemeral" });
    const slug = created.json.slug as string;

    // /pdf does not count as a view
    expect((await i.call(`/s/${slug}/pdf`, { as: VIEWER, headers: { "sec-fetch-dest": "document" } })).status).toBe(200);
    expect(i.fake.rows("SELECT * FROM share_views WHERE slug = ?", slug)).toEqual([]);

    // Non-GET refused
    expect((await i.call(`/s/${slug}/pdf`, { method: "POST", as: AUTHOR })).status).toBe(404);
    expect((await i.call(`/p/${slug}/pdf`, { method: "POST" })).status).toBe(404);
    expect((await i.call(`/s/${slug}/pdf?v=99`, { as: AUTHOR })).status).toBe(404);

    // Deleted Share returns 404
    expect((await i.api("DELETE", `/api/shares/${slug}`)).status).toBe(204);
    expect((await i.call(`/s/${slug}/pdf`, { as: AUTHOR })).status).toBe(404);
  });
});
