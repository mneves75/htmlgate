// The public landing (site/), served by its own Worker under `wrangler dev`, separate from every Instance:
// the Access application gates an Instance's Worker on every hostname, so the landing never lives there.
import { readFile } from "node:fs/promises";
import { request } from "node:http";
import { join } from "node:path";
import type { Route } from "playwright-core";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
// @ts-expect-error plain JavaScript module
import { checkAppGated, checkTarget, deployPlan } from "../scripts/site-deploy.mjs";
import worker from "../site/src/worker";
import { axe, newPage, sideways, still } from "./pw";
import { startSite } from "./wrangler";

const APP = "https://app.htmlgate.com/";
const CSP = "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; img-src 'self'; media-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
// First-party analytics: another Worker of the owner's answers /_glass/ on the live host. A new script needs its own line here.
const SCRIPTS = [
  '<script defer src="/_glass/s.js" referrerpolicy="no-referrer" fetchpriority="low">',
  '<script defer src="/glass-boot.js" data-project="htmlgate" data-persistence="cookieless" data-host="/_glass" referrerpolicy="no-referrer" fetchpriority="low">',
];
const PAGES = [
  {
    path: "/", lang: "pt-BR", canonical: "https://htmlgate.com/", other: "/en/",
    title: "htmlgate: hospedagem privada de HTML para agentes de IA",
    description: "Um comando publica, um login protege. Na sua conta Cloudflare.",
    imageAlt: "Marca htmlgate e endereço htmlgate.com.",
  },
  {
    path: "/en/", lang: "en-US", canonical: "https://htmlgate.com/en/", other: "/",
    title: "htmlgate: private HTML hosting for AI agents",
    description: "One command publishes. One sign-in protects it. In your own Cloudflare account.",
    imageAlt: "htmlgate wordmark and htmlgate.com address.",
  },
];

// The privacy notice: one page per language, linked from both landings' footers.
const PRIVACY = [
  { path: "/privacidade/", lang: "pt-BR", canonical: "https://htmlgate.com/privacidade/", other: "/en/privacy/", home: "/" },
  { path: "/en/privacy/", lang: "en-US", canonical: "https://htmlgate.com/en/privacy/", other: "/privacidade/", home: "/en/" },
];

let site: { base: string; stop: () => Promise<void> };
let base: string;
let port: number;

/** One request with a chosen Host header, which fetch() cannot set. Redirects are not followed. */
function hit(path: string, opts: { host?: string; method?: string; userAgent?: string } = {}): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method: opts.method ?? "GET", headers: {
      ...(opts.host ? { host: opts.host } : {}),
      ...(opts.userAgent ? { "user-agent": opts.userAgent } : {}),
    } }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

beforeAll(async () => {
  site = await startSite();
  base = site.base;
  port = Number(new URL(base).port);
});

afterAll(() => site?.stop());

describe("pages", () => {
  test.each(PAGES)("$path offers each film as AV1, then as H.264 for the rest, within its budget", async ({ path }) => {
    const { body } = await hit(path);
    const films = [...body.matchAll(/<video\b([^>]+) poster="([^"]+)"><source src="([^"]+)" type='([^']+)'><source src="([^"]+)" type="video\/mp4"><\/video>/g)];
    expect(films).toHaveLength(2);
    const bytes = { poster: 0, av1: 0, h264: 0 };
    for (const [, attributes, poster, av1, type, h264] of films) {
      expect(attributes).toContain('preload="none"');
      expect(attributes).toContain('width="1920" height="1080"');
      for (const [kind, asset, served] of [["poster", poster!, "image/webp"], ["av1", av1!, "video/mp4"], ["h264", h264!, "video/mp4"]] as const) {
        const response = await fetch(new URL(asset, base), { method: "HEAD" });
        expect([response.status, response.headers.get("content-type")]).toEqual([200, served]);
        const file = await readFile(join("site/public", asset));
        bytes[kind] += file.length;
        if (kind !== "av1") continue;
        // A browser reads only this text to decide whether it can play the file, so it has to say what the file holds.
        const [level, depth] = [...file.subarray(file.indexOf("av1C") + 5)];
        expect(type).toBe(`video/mp4; codecs="av01.${level! >> 5}.${String(level! & 31).padStart(2, "0")}${depth! & 128 ? "H" : "M"}.${depth! & 64 ? "10" : "08"},opus"`);
        expect(file.includes("Opus")).toBe(true);
      }
    }
    expect(bytes.poster).toBeLessThanOrEqual(24_000);
    expect(bytes.av1).toBeLessThanOrEqual(2_700_000);
    expect(bytes.h264).toBeLessThanOrEqual(3_900_000);
  });

  test.each(PAGES)("$path gives Twitterbot a localized large-image card and a public JPEG in its initial HTML", async (p) => {
    const userAgent = "Twitterbot/1.0";
    const r = await hit(p.path, { host: "htmlgate.com", userAgent });
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toMatch(/^text\/html/);
    expect(r.headers.location).toBeUndefined();
    expect(r.headers["x-robots-tag"]).toBeUndefined();
    expect(r.body).toContain(`<html lang="${p.lang}">`);
    // The tab title is not covered by the og/twitter assertions below, so it is pinned here.
    expect(r.body).toContain(`<title>${p.title}</title>`);
    expect(r.body).toContain(`<link rel="canonical" href="${p.canonical}">`);
    const meta = (name: string) => {
      const matches = [...r.body.matchAll(new RegExp(`<meta\\b(?=[^>]*\\b(?:name|property)="${name}")(?=[^>]*\\bcontent="([^"]*)")[^>]*>`, "g"))];
      expect(matches, `${p.path} ${name} must occur exactly once`).toHaveLength(1);
      return matches[0]![1]!;
    };
    const image = meta("og:image");
    expect(image).toBe("https://htmlgate.com/media/htmlgate-15s.jpg");
    expect(meta("og:image:type")).toBe("image/jpeg");
    expect(meta("og:image:width")).toBe("1600");
    expect(meta("og:image:height")).toBe("900");
    expect(meta("og:image:alt")).toBe(p.imageAlt);
    expect(meta("og:title")).toBe(p.title);
    expect(meta("og:description")).toBe(p.description);
    expect(meta("og:url")).toBe(p.canonical);
    expect(meta("twitter:card")).toBe("summary_large_image");
    expect(meta("twitter:title")).toBe(p.title);
    expect(meta("twitter:description")).toBe(p.description);
    expect(meta("twitter:image")).toBe(image);
    expect(meta("twitter:image:alt")).toBe(p.imageAlt);

    // Validate the advertised production URL above; fetch its path from this local Worker.
    const localImage = new URL(new URL(image).pathname, base);
    for (const method of ["GET", "HEAD"]) {
      const response = await fetch(localImage, { method, headers: { "user-agent": userAgent }, redirect: "manual" });
      expect(response.status, `${method} ${localImage.pathname}`).toBe(200);
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("www-authenticate")).toBeNull();
      expect(response.headers.get("content-type")).toMatch(/^image\/jpeg(?:;|$)/);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (method === "HEAD") {
        expect(bytes.length).toBe(0);
      } else {
        expect([...bytes.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
        expect([...bytes.subarray(-2)]).toEqual([0xff, 0xd9]);
        // Project image budget, not a claim about X's current limits.
        expect(bytes.length).toBeLessThan(5 * 1024 * 1024);
      }
    }
    const robots = await hit("/robots.txt", { host: "htmlgate.com", userAgent });
    expect(robots.status).toBe(200);
    expect(robots.body).toContain("Allow: /");
    expect(robots.body).not.toMatch(/Disallow: \/\s*$/m);
  });

  test.each(PAGES)("$path is the $lang page, with its canonical URL and both alternates", async (p) => {
    const r = await hit(p.path, { host: "htmlgate.com" });
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toMatch(/^text\/html/);
    expect(r.body).toContain(`<html lang="${p.lang}">`);
    expect(r.body).toContain(`<link rel="canonical" href="${p.canonical}">`);
    expect(r.body).toContain(`<link rel="alternate" hreflang="pt-BR" href="https://htmlgate.com/">`);
    expect(r.body).toContain(`<link rel="alternate" hreflang="en-US" href="https://htmlgate.com/en/">`);
    expect(r.body).toContain(`<link rel="alternate" hreflang="x-default" href="https://htmlgate.com/">`);
    // The other language is one visible link away, marked with its own language.
    expect(r.body).toMatch(new RegExp(`<a [^>]*href="${p.other.replace(/\//g, "\\/")}"[^>]*hreflang=`));
  });

  test.each([...PAGES, ...PRIVACY])("$path omits the owner-only app.htmlgate.com sign-in button and links nowhere unexpected on htmlgate.com", async (p) => {
    const { body } = await hit(p.path);
    expect(body).not.toMatch(/href="https:\/\/app\.htmlgate\.com/i);
    expect(body).not.toMatch(/class="signin"/i);
    expect(body).not.toMatch(/O que é o "Entrar" lá em cima\?|What is "Sign in" up top\?/);
    const hosts = [...body.matchAll(/href="https:\/\/([^/"]+)/g)].map((m) => m[1]);
    for (const h of hosts.filter((h) => h!.endsWith("htmlgate.com"))) expect(["htmlgate.com"]).toContain(h);
  });

  test.each([...PAGES, ...PRIVACY])("$path loads nothing from elsewhere and runs only the two scripts of its own analytics", async (p) => {
    const { body } = await hit(p.path);
    expect(body.match(/<script\b[^>]*>/gi)).toEqual(SCRIPTS);
    expect(body).not.toMatch(/<script[^>]*>[^<]/i);
    expect(body).not.toMatch(/\son[a-z]+=/i);
    // An inline style would be dropped by the CSP without a sound.
    expect(body).not.toMatch(/\sstyle=|<style\b/i);
    for (const m of body.matchAll(/<(?:link|img|source|script)\b[^>]*\s(?:src|href)="([^"]+)"/g)) {
      if (/rel="(?:canonical|alternate)"/.test(m[0])) continue;
      // A fragment names an element of this page: nothing is fetched for it.
      expect(m[1], m[0]).toMatch(/^(\/(?!\/)|#)/);
    }
  });

  test("every in-page anchor has its target, and every local link and resource answers 200", async () => {
    for (const p of [...PAGES, ...PRIVACY, { path: "/no-such-page" }]) {
      const { body } = await hit(p.path);
      const ids = new Set([...body.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
      for (const m of body.matchAll(/(?:href="#|aria-labelledby=")([^"]+)"/g)) expect(ids.has(m[1]), `${p.path} #${m[1]}`).toBe(true);
      for (const m of body.matchAll(/(?:href|src)="(\/(?!_glass\/)[^"#]*)"/g)) expect((await hit(m[1]!)).status, `${p.path} ${m[1]}`).toBe(200);
    }
  });

  test("source and configuration files are not served", async () => {
    for (const path of ["/../src/worker.ts", "/%2e%2e/src/worker.ts", "/.assetsignore", "/_headers", "/_redirects", "/wrangler.jsonc", "/src/worker.ts"]) {
      const r = await hit(path, { host: "htmlgate.com" });
      expect([301, 307, 308, 404], path).toContain(r.status);
      expect(r.body, path).not.toContain("SITE_ORIGIN");
    }
  });

  test("both languages carry the same sections in the same order", async () => {
    const ids = (html: string) => [...html.matchAll(/<section [^>]*id="([^"]+)"/g)].map((m) => m[1]);
    const pt = ids((await hit("/")).body);
    expect(pt.length).toBeGreaterThanOrEqual(5);
    expect(ids((await hit("/en/")).body)).toEqual(pt);
  });

  test.each(PRIVACY)("$path is the $lang privacy notice, with its canonical URL, both alternates and the contact address", async (p) => {
    const r = await hit(p.path, { host: "htmlgate.com" });
    expect(r.status).toBe(200);
    expect(r.body).toContain(`<html lang="${p.lang}">`);
    expect(r.body).toContain(`<link rel="canonical" href="${p.canonical}">`);
    expect(r.body).toContain(`<link rel="alternate" hreflang="pt-BR" href="https://htmlgate.com/privacidade/">`);
    expect(r.body).toContain(`<link rel="alternate" hreflang="en-US" href="https://htmlgate.com/en/privacy/">`);
    expect(r.body).toMatch(new RegExp(`<a [^>]*href="${p.other.replace(/\//g, "\\/")}"[^>]*hreflang=`));
    expect(r.body).toContain('<a href="mailto:privacidade@htmlgate.com">privacidade@htmlgate.com</a>');
    expect(r.headers["content-security-policy"]).toBe(CSP);
    // The landing in the same language links to it from its footer.
    expect((await hit(p.home)).body).toMatch(new RegExp(`<footer id="end">[\\s\\S]*href="${p.path.replace(/\//g, "\\/")}"[\\s\\S]*</footer>`));
  });

  test("both privacy notices carry the same sections in the same order, and the sitemap lists them", async () => {
    const ids = (html: string) => [...html.matchAll(/<section [^>]*id="([^"]+)"/g)].map((m) => m[1]);
    const pt = ids((await hit("/privacidade/")).body);
    expect(pt).toEqual(["site", "instances", "sharing", "rights", "contact"]);
    expect(ids((await hit("/en/privacy/")).body)).toEqual(pt);
    const sitemap = (await hit("/sitemap.xml")).body;
    for (const p of PRIVACY) expect(sitemap).toContain(`<loc>${p.canonical}</loc>`);
  });

  test("security.txt says where to report a vulnerability, and has not expired (RFC 9116)", async () => {
    const r = await hit("/.well-known/security.txt", { host: "htmlgate.com" });
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toMatch(/^text\/plain/);
    const field = (name: string) => r.body.match(new RegExp(`^${name}: (.+)$`, "m"))?.[1];
    expect(field("Contact")).toBe("https://github.com/mneves75/htmlgate/security/advisories/new");
    expect(field("Policy")).toBe("https://github.com/mneves75/htmlgate/blob/main/SECURITY.md");
    expect(field("Canonical")).toBe("https://htmlgate.com/.well-known/security.txt");
    // A lapsed file must be renewed (at most a year ahead), so this fails the day it expires.
    const expires = Date.parse(field("Expires") ?? "");
    expect(expires).toBeGreaterThan(Date.now());
    // RFC 9116 asks for less than a year: a renewal sets a date within a year of the day it is made.
    expect(expires - Date.now()).toBeLessThan(366 * 24 * 60 * 60 * 1000);
  });

  test("/en without its slash goes to /en/", async () => {
    const r = await hit("/en");
    expect(r.status).toBeGreaterThanOrEqual(301);
    expect(r.status).toBeLessThanOrEqual(308);
    expect(r.headers.location).toMatch(/\/en\/$/);
  });

  test("an unknown path is a 404 page, not the home page", async () => {
    const r = await hit("/nope");
    expect(r.status).toBe(404);
    expect(r.body).not.toContain('<link rel="canonical"');
    expect(r.body).toContain('name="robots" content="noindex"');
  });
});

describe("transport", () => {
  test("pages, redirects and the 404 all tell browsers to use HTTPS for a year, subdomains included", async () => {
    for (const [path, host, status] of [["/", "htmlgate.com", 200], ["/", "www.htmlgate.com", 301], ["/nope", "htmlgate.com", 404]] as const) {
      const r = await hit(path, { host });
      expect(r.status, `${host}${path}`).toBe(status);
      expect(r.headers["strict-transport-security"], `${host}${path}`).toBe("max-age=31536000; includeSubDomains");
    }
  });
});

describe("redirects", () => {
  test("/app goes to app.htmlgate.com, temporarily, and forwards nothing the visitor sent", async () => {
    // 302: browsers keep a 301 for good, and the app's address may still change.
    for (const [path, method] of [["/app", "GET"], ["/app", "HEAD"], ["/app/", "GET"], ["/app?next=https://evil.example/", "GET"]] as const) {
      const r = await hit(path, { host: "htmlgate.com", method });
      expect(r.status).toBe(302);
      expect(r.headers.location).toBe(APP);
    }
    expect((await hit("/app/anything")).status).toBe(404);
  });

  test("www.htmlgate.com goes to htmlgate.com, keeping the path and query, for pages and files alike", async () => {
    for (const [path, to] of [["/en/?ref=a%20b&x=%E2%9C%93&empty=&flag", "/en/?ref=a%20b&x=%E2%9C%93&empty=&flag"], ["/style.css", "/style.css"], ["/", "/"]]) {
      for (const method of ["GET", "HEAD"]) {
        const r = await hit(path!, { host: "www.htmlgate.com", method });
        expect(r.status, `${method} ${path}`).toBe(301);
        expect(r.headers.location, `${method} ${path}`).toBe(`https://htmlgate.com${to}`);
      }
    }
  });

  test("a www path that looks like another host stays a path on htmlgate.com", async () => {
    for (const path of ["//evil.example/x", "/%2F%2Fevil.example/x", "/\\evil.example/x", "//evil.example/%2E%2E/", "/%5Cevil.example", "/@evil.example", "/.evil.example", "///evil.example"]) {
      const r = await hit(path, { host: "www.htmlgate.com" });
      expect(r.status, path).toBe(301);
      expect(new URL(r.headers.location as string).host, path).toBe("htmlgate.com");
    }
    for (const host of ["WWW.HTMLGATE.COM", "www.htmlgate.com:443"]) {
      expect((await hit("/en/", { host })).headers.location, host).toBe("https://htmlgate.com/en/");
    }
  });

  test("another host is never redirected to itself or elsewhere", async () => {
    for (const host of ["www.evil.example", "evil.example", "www.htmlgate.com.evil.example"]) {
      const r = await hit("/", { host });
      expect(r.status, host).toBe(200);
      expect(r.headers.location, host).toBeUndefined();
    }
  });

  test("a change request is refused, not redirected or served", async () => {
    for (const [path, host, method] of [["/", "htmlgate.com", "POST"], ["/app", "htmlgate.com", "POST"], ["/", "www.htmlgate.com", "POST"], ["/", "htmlgate.com", "PUT"], ["/", "htmlgate.com", "DELETE"], ["/", "htmlgate.com", "PATCH"], ["/", "htmlgate.com", "OPTIONS"]] as const) {
      const r = await hit(path, { host, method });
      expect(r.status, `${host}${path}`).toBe(405);
      expect(r.headers.allow).toBe("GET, HEAD");
    }
  });
});

describe("headers", () => {
  test.each([
    ["/", "GET"], ["/en/", "GET"], ["/style.css", "GET"], ["/nope", "GET"], ["/robots.txt", "GET"], ["/", "HEAD"], ["/app", "GET"], ["/", "POST"],
  ])("%s (%s) carries the strict CSP and the hardening headers", async (path, method) => {
    const r = await hit(path, { host: "htmlgate.com", method });
    expect(r.headers["content-security-policy"]).toBe(CSP);
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(r.headers["x-frame-options"]).toBe("DENY");
    expect(r.headers["cross-origin-opener-policy"]).toBe("same-origin");
    expect(r.headers["cross-origin-resource-policy"]).toBe("same-origin");
    expect(r.headers["permissions-policy"]).toContain("camera=()");
    expect(r.headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    // The landing is public and the same for everyone: cacheable, unlike an Instance's no-store pages.
    expect(r.headers["cache-control"]).toBe("public, max-age=300, no-transform");
    expect(r.headers["vary"]).toMatch(/accept-encoding/i);
  });

  test("social media assets under /media/ permit cross-origin resource loading for cards", async () => {
    const r = await hit("/media/htmlgate-15s.jpg", { host: "htmlgate.com" });
    expect(r.status).toBe(200);
    expect(r.headers["cross-origin-resource-policy"]).toBe("cross-origin");
  });

  test("the canonical host is indexable, and every other host (the workers.dev preview) is not", async () => {
    expect((await hit("/", { host: "htmlgate.com" })).headers["x-robots-tag"]).toBeUndefined();
    for (const path of ["/", "/style.css", "/nope", "/sitemap.xml"]) {
      expect((await hit(path, { host: "htmlgate-site.example.workers.dev" })).headers["x-robots-tag"], path).toBe("noindex");
    }
    const robots = await hit("/robots.txt", { host: "htmlgate.com" });
    expect(robots.body).toContain("Allow: /");
    expect(robots.body).not.toMatch(/Disallow: \/\s*$/m);
    expect(robots.body).toContain("Sitemap: https://htmlgate.com/sitemap.xml");
    const sitemap = (await hit("/sitemap.xml")).body;
    expect(sitemap).toContain("<loc>https://htmlgate.com/</loc>");
    expect(sitemap).toContain("<loc>https://htmlgate.com/en/</loc>");
  });
});

describe("in a real browser", () => {
  test.each([[1280, 900], [375, 812], [320, 640]])("at %i px every page passes axe for WCAG 2.2 AA in light and dark, and never scrolls sideways", async (width, height) => {
    const page = await newPage({ viewport: { width, height } });
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      for (const { path } of [...PAGES, ...PRIVACY, { path: "/en/not-a-page" }]) {
        const at = `${path} ${colorScheme}`, landing = PAGES.some((p) => p.path === path), found = path !== "/en/not-a-page";
        await page.goto(base + path);
        await still(page);
        expect(await axe(page), at).toEqual([]);
        expect(await sideways(page), at).toBeNull();
        // The first Tab shows the skip link, over the whole header: half a control would be too small a target (axe target-size).
        await page.keyboard.press("Tab");
        expect(await page.evaluate("document.activeElement.className"), `${at}: first Tab`).toBe(found ? "skip" : "button");
        expect(await axe(page), `${at}: skip link shown`).toEqual([]);
        if (!landing) continue;
        const [copy, command] = await Promise.all([".copy", ".cmd"].map(async (part) => (await page.locator(part).first().boundingBox())!));
        expect(command!.x >= copy!.x + copy!.width, `${at}: the command is beside the intro`).toBe(width === 1280);
        // The first click after it lands: the page does not move back from under the pointer.
        await page.click(".film-picker > summary");
        await expect.poll(() => page.locator(".film video[controls]").filter({ visible: true }).count()).toBe(2);
        expect(await axe(page), `${at}: films shown`).toEqual([]);
      }
    }
  }, 120_000);

  // What the privacy notice promises. The live host's own client is a stand-in here: it keeps what it was given.
  test("the analytics gets no visitor or session id, no query, no fragment and only the origin of another site, and no other host runs it", async () => {
    const page = await newPage();
    const calls: { referer?: string; method: string }[] = [];
    const client = "window.glass = { init: (given) => { window.given = given; } };";
    const serve = async (route: Route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/_glass/s.js") return route.fulfill({ contentType: "text/javascript", body: client });
      if (url.pathname.startsWith("/_glass/")) {
        calls.push({ referer: route.request().headers().referer, method: route.request().method() });
        return route.fulfill({ status: 204 });
      }
      const res = await fetch(base + url.pathname + url.search);
      return route.fulfill({ status: res.status, contentType: res.headers.get("content-type")!, headers: { "content-security-policy": CSP }, body: Buffer.from(await res.arrayBuffer()) });
    };
    for (const host of ["https://htmlgate.com", "https://htmlgate-site.example.workers.dev"]) await page.route(`${host}/**`, serve);
    await page.goto("https://htmlgate.com/en/?email=a@b.test#install", { referer: "https://news.example.com/item?u=alice" });
    const given = await page.evaluate(`(() => {
      const { beforeSend, ...options } = window.given;
      const event = (more) => beforeSend({ distinct_id: "d", user_id: "u", session_id: "s", url: location.href, referrer: document.referrer, ...more });
      return [options, event({ props: { source: location.origin + "/x.js?v=1#2" } }), event({ referrer: "https://news.example.com/item?u=alice" }), event({ url: "javascript:1", referrer: "nope:x" }), beforeSend("text")];
    })()`);
    const nobody = { distinct_id: null, user_id: null, session_id: null, url: "https://htmlgate.com/en/" };
    expect(given).toEqual([
      { host: "/_glass", project: "htmlgate", persistence: "cookieless", replay: false, flags: false, autocapture: { pageviews: true, clicks: false, errors: true, webVitals: true } },
      { ...nobody, referrer: "https://news.example.com", props: { source: "https://htmlgate.com/x.js" } }, { ...nobody, referrer: "https://news.example.com" }, { ...nobody, referrer: null }, null,
    ]);
    // A request for the client's own address would carry the page's address, query included.
    await page.evaluate(`Promise.all([fetch("/_glass/i", { method: "POST", body: "{}" }), navigator.sendBeacon("/_glass/i", "{}")])`);
    await expect.poll(() => calls).toEqual([{ referer: undefined, method: "POST" }, { referer: undefined, method: "POST" }]);
    await page.goto("https://htmlgate-site.example.workers.dev/en/");
    expect(await page.evaluate("[typeof window.glass, typeof window.given]")).toEqual(["object", "undefined"]);
  });

  // The page-level scrollWidth check above misses a table that spills out of its own column without
  // reaching the viewport edge, so every board and frame is measured against its container's content box.
  test("at all responsive breakpoints every board and frame fits inside its column", async () => {
    const widths = [320, 375, 480, 481, 544, 545, 704, 705, 768, 1023, 1024, 1100, 1120, 1280, 1440];
    const page = await newPage();
    for (const { path } of PAGES) {
      await page.goto(base + path);
      for (const width of widths) {
        await page.setViewportSize({ width, height: 900 });
        expect(await page.evaluate(`[...document.querySelectorAll(".cmd, .board, .verbs, .frame")].flatMap((el) => {
          const box = el.parentElement, cs = getComputedStyle(box), r = box.getBoundingClientRect();
          const right = r.right - parseFloat(cs.paddingRight) - parseFloat(cs.borderRightWidth);
          const over = Math.round(el.getBoundingClientRect().right - right);
          return over > 0 ? [el.className + " +" + over + "px"] : [];
        })`), `${path} at ${width}`).toEqual([]);
      }
    }
  });
});

describe("deploying the landing", () => {
  test("a preview is its own Worker on workers.dev and never touches a domain", () => {
    const p = deployPlan(["--preview"]);
    expect(p.name).toBe("htmlgate-site-preview");
    expect(p.domains).toEqual([]);
    expect(p.args).toEqual(["deploy", "-c", "site/wrangler.jsonc", "--name", "htmlgate-site-preview"]);
  });

  test("live always attaches htmlgate.com and www together, so no deploy can drop one of them", () => {
    const p = deployPlan(["--live"]);
    expect(p.name).toBe("htmlgate-site");
    expect(p.domains).toEqual(["htmlgate.com", "www.htmlgate.com"]);
    expect(p.args).toEqual(["deploy", "-c", "site/wrangler.jsonc", "--name", "htmlgate-site", "--domain", "htmlgate.com", "--domain", "www.htmlgate.com"]);
  });

  /** A stand-in for the cf CLI: one page of Workers or Access applications, then an empty page. */
  const cfWith = (workers: unknown[], apps: unknown[] = []) => (...args: string[]) =>
    args[0] === "workers" ? (args.includes("1") ? workers : []) : (args.includes("1") ? apps : []);

  test("a deploy refuses a Worker that is an Instance, and a preview refuses one that serves a domain", () => {
    const preview = deployPlan(["--preview"]);
    const live = deployPlan(["--live"]);
    expect(() => checkTarget(preview, cfWith([]))).not.toThrow();
    expect(() => checkTarget(live, cfWith([{ name: "htmlgate-site", references: { domains: [{ hostname: "htmlgate.com" }] } }]))).not.toThrow();
    expect(() => checkTarget(preview, cfWith([{ name: "htmlgate-site-preview", references: { domains: [{ hostname: "htmlgate.com" }] } }]))).toThrow(/Custom Domain/);
    expect(() => checkTarget(preview, cfWith([{ name: "htmlgate-site-preview" }], [{ name: "htmlgate: htmlgate-site-preview" }]))).toThrow(/Instance/);
    expect(() => checkTarget(live, cfWith([{ name: "htmlgate-site" }], [{ name: "htmlgate: htmlgate-site" }]))).toThrow(/Instance/);
    const pagedApps = (...args: string[]) =>
      args[0] === "workers" ? [] : args.includes("1") ? [{ name: "other" }] : args.includes("2") ? [{ name: "htmlgate: htmlgate-site" }] : [];
    expect(() => checkTarget(live, pagedApps)).toThrow(/Instance/);
    // A list that is not a list fails closed, and the live landing's domains are not a preview's problem.
    const answers = (workers: unknown, apps: unknown) => (...args: string[]) => (args[0] === "workers" ? (args.includes("1") ? workers : []) : apps);
    expect(() => checkTarget(live, answers([], { error: "nope" }))).toThrow(/Access application list/);
    expect(() => checkTarget(live, answers("nope", []))).toThrow();
    expect(() => checkTarget(live, answers([], null))).toThrow();
    expect(() => checkTarget(preview, cfWith([{ name: "htmlgate-site", references: { domains: [{ hostname: "htmlgate.com" }] } }]))).not.toThrow();
    expect(() => checkTarget(live, cfWith([{ id: "w9", name: "htmlgate-site" }], [{ name: "custom-app", destinations: [{ type: "worker", worker_id: "w9" }] }]))).toThrow(/Access/);
  });

  test("going live needs app.htmlgate.com to answer behind its sign-in, so no visitor lands on a dead link", async () => {
    const answer = (status: number, location?: string) => async () => new Response(null, { status, headers: location ? { location } : {} });
    await expect(checkAppGated(answer(302, "https://team.cloudflareaccess.com/cdn-cgi/access/login/app.htmlgate.com?kid=x"))).resolves.toBeUndefined();
    await expect(checkAppGated(answer(200))).rejects.toThrow(/app.htmlgate.com/);
    await expect(checkAppGated(answer(302, "https://evil.example/cloudflareaccess.com"))).rejects.toThrow(/app.htmlgate.com/);
    await expect(checkAppGated(answer(302, "http://team.cloudflareaccess.com/cdn-cgi/access/login/app.htmlgate.com"))).rejects.toThrow(/app.htmlgate.com/);
    await expect(checkAppGated(answer(302, "https://a.b.cloudflareaccess.com/cdn-cgi/access/login/app.htmlgate.com"))).rejects.toThrow(/app.htmlgate.com/);
    await expect(checkAppGated(answer(302, "https://team.cloudflareaccess.com:8443/cdn-cgi/access/login/app.htmlgate.com"))).rejects.toThrow(/app.htmlgate.com/);
    await expect(checkAppGated(async () => { throw new Error("getaddrinfo ENOTFOUND"); })).rejects.toThrow(/app.htmlgate.com/);
  });

  test.each([[[]], [["--preview", "--live"]], [["--prod"]]])("refuses %j: the target must be named, once", (argv) => {
    expect(() => deployPlan(argv)).toThrow(/--preview or --live/);
  });
});

// Page counts: every page a browser navigates to is counted once, nothing else is, and nothing about the visitor is
// stored. The Worker runs in process; its ASSETS binding is the real asset server, for its redirects, 304s and 404.
describe("page counts", () => {
  const ORIGIN = "https://htmlgate.com";
  const ASSETS = {
    fetch: (req: Request) => {
      const u = new URL(req.url);
      const inm = req.headers.get("if-none-match");
      return fetch(`${base}${u.pathname}${u.search}`, { method: req.method, headers: inm ? { "if-none-match": inm } : {}, redirect: "manual" });
    },
  };

  /** A browser's top-level navigation, with what Cloudflare adds in front of the Worker. */
  function navigation(path: string, headers: Record<string, string> = {}) {
    const req = new Request(`${ORIGIN}${path}`, {
      headers: { "sec-fetch-dest": "document", "sec-fetch-mode": "navigate", "user-agent": "Mozilla/5.0 (test)", "cf-connecting-ip": "203.0.113.9", ...headers },
    });
    Object.defineProperty(req, "cf", { value: { country: "PT", colo: "LIS", asn: 64496 } });
    return req;
  }

  async function run(req: Request, binding: "ok" | "missing" | "throwing" = "ok") {
    const points: AnalyticsEngineDataPoint[] = [];
    const PAGE_VIEWS = {
      writeDataPoint: (p?: AnalyticsEngineDataPoint) => {
        if (binding === "throwing") throw new Error("analytics unavailable");
        points.push(p!);
      },
    };
    // A missing binding is a misconfigured deploy, which the Env type rules out; the cast lets the test build one.
    const env = { ASSETS, SITE_ORIGIN: ORIGIN, APP_URL: APP, ...(binding === "missing" ? {} : { PAGE_VIEWS }) };
    const res = await worker.fetch(req, env as unknown as Parameters<typeof worker.fetch>[1]);
    return { res, points, body: await res.text() };
  }

  test.each([...PAGES, ...PRIVACY])("$path writes one point naming the page", async ({ path }) => {
    const { res, points } = await run(navigation(path));
    expect(res.status).toBe(200);
    expect(points).toEqual([{ indexes: [path], blobs: [path, "200", "PT", ""] }]);
  });

  test("text goes as Brotli to who takes it, and a film as it is", async () => {
    const encoding = async (path: string, accepts: string) => (await run(navigation(path, { "accept-encoding": accepts }))).res.headers.get("content-encoding");
    expect(await Promise.all(["/", "/style.css", "/missing", "/media/htmlgate-15s.jpg"].map((path) => encoding(path, "gzip, br, zstd")))).toEqual(["br", "br", "br", null]);
  });

  test("a missing page counts once, as 404, without the address asked for", async () => {
    const { res, points } = await run(navigation("/reset-password?token=s3cret"));
    expect(res.status).toBe(404);
    expect(points).toHaveLength(1);
    expect(JSON.stringify(points[0])).not.toMatch(/reset|s3cret|token/);
    expect(points[0]!.indexes).toEqual(["404"]);
  });

  test("a revisit answered 304 is still a view, and a trailing-slash redirect is not one", async () => {
    const etag = (await run(navigation("/"))).res.headers.get("etag");
    expect(etag).toBeTruthy();
    const again = await run(navigation("/", { "if-none-match": etag! }));
    expect(again.res.status).toBe(304);
    expect(again.points).toEqual([{ indexes: ["/"], blobs: ["/", "304", "PT", ""] }]);
    for (const path of ["/en", "/privacidade", "/en/privacy", "/index.html", "/en/index.html"]) {
      const { res, points } = await run(navigation(path));
      expect(res.status, path).toBe(307);
      expect(points, path).toEqual([]);
    }
  });

  test("a point holds only the page, status, country and referring host", async () => {
    const { points } = await run(navigation("/en/?utm_source=mail&email=a@b.test", { referer: "https://news.example.com/item?id=42&u=alice" }));
    expect(points).toEqual([{ indexes: ["/en/"], blobs: ["/en/", "200", "PT", "news.example.com"] }]);
    for (const secret of ["203.0.113.9", "Mozilla", "utm_source", "a@b.test", "LIS", "64496", "item?id", "alice"]) expect(JSON.stringify(points)).not.toContain(secret);
    for (const referer of [`${ORIGIN}/`, "https://www.htmlgate.com/"]) {
      expect((await run(navigation("/privacidade/", { referer }))).points[0]!.blobs![3]).toBe("");
    }
  });

  test.each([
    ["a fetch without Fetch Metadata", new Request(`${ORIGIN}/`)],
    ["an iframe", navigation("/", { "sec-fetch-dest": "iframe" })],
    ["a prefetch", navigation("/en/", { "sec-purpose": "prefetch" })],
    ["a prerender", navigation("/en/", { "sec-purpose": "prefetch;prerender" })],
    ["HEAD", new Request(`${ORIGIN}/`, { method: "HEAD", headers: { "sec-fetch-dest": "document" } })],
    ["the stylesheet", navigation("/style.css", { "sec-fetch-dest": "style" })],
    ["the sitemap", navigation("/sitemap.xml")],
    ["the www host", new Request("https://www.htmlgate.com/", { headers: { "sec-fetch-dest": "document" } })],
    ["a workers.dev preview", new Request("https://htmlgate-site.someone.workers.dev/", { headers: { "sec-fetch-dest": "document" } })],
    ["the /app redirect", navigation("/app")],
  ])("%s writes nothing", async (_name, req) => {
    expect((await run(req)).points).toEqual([]);
  });

  test.each(["missing", "throwing"] as const)("with the binding %s, the page and its headers are unchanged", async (mode) => {
    const control = await run(navigation("/"));
    const { res, body } = await run(navigation("/"), mode);
    expect(res.status).toBe(200);
    expect(body).toBe(control.body);
    for (const h of ["content-security-policy", "strict-transport-security", "x-content-type-options", "referrer-policy", "cache-control"]) {
      expect(res.headers.get(h), h).toBe(control.res.headers.get(h));
    }
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});
