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

const HOST = "htmlgate.com", ORIGIN = `https://${HOST}`, APP = "https://app.htmlgate.com/";
const CSP = "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; img-src 'self'; media-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
// First-party analytics: another Worker of the owner's answers /_glass/ on the live host. A new script needs its own line here.
const SCRIPTS = [
  '<script defer src="/_glass/s.js" referrerpolicy="no-referrer" fetchpriority="low">',
  '<script defer src="/glass-boot.js" data-project="htmlgate" data-persistence="cookieless" data-host="/_glass" referrerpolicy="no-referrer" fetchpriority="low">',
];
const PAGES = [{ path: "/", lang: "pt-BR", other: "/en/" }, { path: "/en/", lang: "en-US", other: "/" }];
const PRIVACY = [{ path: "/privacidade/", lang: "pt-BR", other: "/en/privacy/", home: "/" }, { path: "/en/privacy/", lang: "en-US", other: "/privacidade/", home: "/en/" }];

let site: { base: string; stop: () => Promise<void> };
let base: string;
beforeAll(async () => { ({ base } = site = await startSite()); });
afterAll(() => site?.stop());

/** One request with a chosen Host header, which fetch() cannot set. Redirects are not followed. */
function hit(path: string, { host = HOST, method = "GET" } = {}): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: new URL(base).port, path, method, headers: { host } }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end();
  });
}
const sections = (html: string) => [...html.matchAll(/<section [^>]*id="([^"]+)"/g)].map((m) => m[1]);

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

  test.each([...PAGES, ...PRIVACY])("$path is the $lang page, in the sitemap, and the other language says the same one marked link away", async ({ path, lang, other }) => {
    const { status, headers, body } = await hit(path);
    expect([status, headers["content-type"], headers["x-robots-tag"]]).toEqual([200, expect.stringMatching(/^text\/html/), undefined]);
    const [pt, en] = lang === "pt-BR" ? [path, other] : [other, path];
    for (const part of [
      `<html lang="${lang}">`, `<link rel="canonical" href="${ORIGIN}${path}">`,
      ...[["pt-BR", pt], ["en-US", en], ["x-default", pt]].map(([code, at]) => `<link rel="alternate" hreflang="${code}" href="${ORIGIN}${at}">`),
    ]) expect(body).toContain(part);
    expect(body).toMatch(new RegExp(`<a [^>]*href="${other}"[^>]*hreflang=`));
    expect(sections(body).length).toBeGreaterThanOrEqual(5);
    expect(sections((await hit(other)).body)).toEqual(sections(body));
    expect((await hit("/sitemap.xml")).body).toContain(`<loc>${ORIGIN}${path}</loc>`);
    // The owner's own Instance is nobody else's to open: a visitor who followed a link there would meet a sign-in they cannot pass.
    expect(body).not.toContain('href="https://app.htmlgate.com');
  });

  test.each(PRIVACY)("$path gives an address to write to, and the landing in its language links to it", async ({ path, home }) => {
    expect((await hit(path)).body).toContain('<a href="mailto:privacidade@htmlgate.com">privacidade@htmlgate.com</a>');
    expect((await hit(home)).body).toMatch(new RegExp(`<footer id="end">[\\s\\S]*href="${path}"[\\s\\S]*</footer>`));
  });

  test.each(PAGES)("$path gives a card its own title and address, and a picture any site may show, of the size the card says", async ({ path }) => {
    const { body } = await hit(path);
    const says = (name: string) => {
      const all = [...body.matchAll(new RegExp(`<meta (?:name|property)="${name}" content="([^"]+)">`, "g"))].map((m) => m[1]!);
      expect(all, name).toHaveLength(1);
      return all[0]!;
    };
    const title = /<title>([^<]+)</.exec(body)![1];
    expect([says("og:title"), says("twitter:title"), says("og:url"), says("twitter:card")]).toEqual([title, title, ORIGIN + path, "summary_large_image"]);
    for (const part of ["description", "image", "image:alt"]) expect(says(`twitter:${part}`)).toBe(says(`og:${part}`));
    const picture = new URL(says("og:image"));
    expect(picture.origin).toBe(ORIGIN);
    const response = await fetch(base + picture.pathname, { redirect: "manual" });
    expect([response.status, response.headers.get("content-type"), response.headers.get("cross-origin-resource-policy")]).toEqual([200, says("og:image:type"), "cross-origin"]);
    const jpeg = Buffer.from(await response.arrayBuffer());
    // The frame header of a progressive JPEG: its height, then its width.
    const frame = jpeg.indexOf(Buffer.from([0xff, 0xc2, 0x00]));
    expect([jpeg.readUInt16BE(frame + 7), jpeg.readUInt16BE(frame + 5)].map(String)).toEqual([says("og:image:width"), says("og:image:height")]);
  });

  test.each([...PAGES, ...PRIVACY])("$path loads nothing from elsewhere and runs only the two scripts of its own analytics", async ({ path }) => {
    const { body } = await hit(path);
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
    for (const { path } of [...PAGES, ...PRIVACY, { path: "/no-such-page" }]) {
      const { body } = await hit(path);
      const ids = new Set([...body.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
      for (const m of body.matchAll(/(?:href="#|aria-labelledby=")([^"]+)"/g)) expect(ids.has(m[1]), `${path} #${m[1]}`).toBe(true);
      for (const m of body.matchAll(/(?:href|src)="(\/(?!_glass\/)[^"#]*)"/g)) expect((await hit(m[1]!)).status, `${path} ${m[1]}`).toBe(200);
    }
  });

  test("source and configuration files are not served", async () => {
    for (const path of ["/../src/worker.ts", "/%2e%2e/src/worker.ts", "/.assetsignore", "/_headers", "/_redirects", "/wrangler.jsonc", "/src/worker.ts"]) {
      const r = await hit(path);
      expect([301, 307, 308, 404], path).toContain(r.status);
      expect(r.body, path).not.toContain("SITE_ORIGIN");
    }
  });

  test("security.txt says where to report a vulnerability, and has not expired (RFC 9116)", async () => {
    const r = await hit("/.well-known/security.txt");
    expect([r.status, r.headers["content-type"]]).toEqual([200, expect.stringMatching(/^text\/plain/)]);
    const field = (name: string) => r.body.match(new RegExp(`^${name}: (.+)$`, "m"))?.[1];
    expect(["Contact", "Policy", "Canonical"].map(field)).toEqual([
      "https://github.com/mneves75/htmlgate/security/advisories/new", "https://github.com/mneves75/htmlgate/blob/main/SECURITY.md", `${ORIGIN}/.well-known/security.txt`,
    ]);
    // A lapsed file must be renewed, so this fails the day it expires. RFC 9116 asks for a date less than a year ahead.
    const left = Date.parse(field("Expires") ?? "") - Date.now();
    expect(left > 0 && left < 366 * 24 * 60 * 60 * 1000, field("Expires")).toBe(true);
  });
});

describe("answers", () => {
  test("a page, a file, a miss, a redirect and a refusal all carry the strict policy, a year of HTTPS and the hardening headers", async () => {
    for (const [path, status, opts] of [
      ["/", 200], ["/style.css", 200], ["/nope", 404], ["/robots.txt", 200], ["/", 200, { method: "HEAD" }], ["/app", 302], ["/", 405, { method: "POST" }], ["/", 301, { host: "www.htmlgate.com" }],
    ] as const) {
      const r = await hit(path, opts);
      expect({ status: r.status, ...r.headers }, `${JSON.stringify(opts)} ${path}`).toMatchObject({
        status, "content-security-policy": CSP, "strict-transport-security": "max-age=31536000; includeSubDomains", "x-content-type-options": "nosniff", "x-frame-options": "DENY",
        "cross-origin-opener-policy": "same-origin", "cross-origin-resource-policy": "same-origin", "permissions-policy": expect.stringContaining("camera=()"),
        // The landing is public and the same for everyone: cacheable, unlike an Instance's no-store pages.
        "referrer-policy": "strict-origin-when-cross-origin", "cache-control": "public, max-age=300, no-transform", vary: expect.stringMatching(/accept-encoding/i),
      });
    }
    expect((await hit("/nope")).body).toContain('name="robots" content="noindex"');
  });

  test("the canonical host is indexable, and every other host (the workers.dev preview) is not", async () => {
    for (const path of ["/", "/style.css", "/nope", "/sitemap.xml"]) {
      expect((await hit(path, { host: "htmlgate-site.example.workers.dev" })).headers["x-robots-tag"], path).toBe("noindex");
    }
    const { body } = await hit("/robots.txt");
    expect(body).toContain("Allow: /");
    expect(body).not.toMatch(/Disallow: \/\s*$/m);
    expect(body).toContain(`Sitemap: ${ORIGIN}/sitemap.xml`);
  });

  test("/app goes to app.htmlgate.com, temporarily, and forwards nothing the visitor sent", async () => {
    // 302: browsers keep a 301 for good, and the app's address may still change.
    for (const path of ["/app", "/app/", "/app?next=https://evil.example/"]) {
      const r = await hit(path);
      expect([r.status, r.headers.location], path).toEqual([302, APP]);
    }
    expect((await hit("/app/anything")).status).toBe(404);
  });

  test("www.htmlgate.com goes to htmlgate.com, keeping the path and query, and to no other host whatever the path looks like", async () => {
    for (const path of ["/en/?ref=a%20b&x=%E2%9C%93&empty=&flag", "/style.css", "/"]) {
      const r = await hit(path, { host: "www.htmlgate.com" });
      expect([r.status, r.headers.location], path).toEqual([301, ORIGIN + path]);
    }
    for (const path of ["//evil.example/x", "/%2F%2Fevil.example/x", "/\\evil.example/x", "//evil.example/%2E%2E/", "/%5Cevil.example", "/@evil.example", "/.evil.example", "///evil.example"]) {
      const r = await hit(path, { host: "www.htmlgate.com" });
      expect([r.status, new URL(r.headers.location as string).host], path).toEqual([301, HOST]);
    }
    for (const host of ["WWW.HTMLGATE.COM", "www.htmlgate.com:443"]) expect((await hit("/en/", { host })).headers.location, host).toBe(`${ORIGIN}/en/`);
    for (const host of ["www.evil.example", "evil.example", "www.htmlgate.com.evil.example"]) {
      const r = await hit("/", { host });
      expect([r.status, r.headers.location], host).toEqual([200, undefined]);
    }
  });

  test("a change request is refused, not redirected or served", async () => {
    for (const [path, host, method] of [["/", HOST, "PUT"], ["/app", HOST, "POST"], ["/", "www.htmlgate.com", "DELETE"], ["/", HOST, "OPTIONS"]] as const) {
      const r = await hit(path, { host, method });
      expect([r.status, r.headers.allow], `${method} ${host}${path}`).toEqual([405, "GET, HEAD"]);
    }
  });
});

describe("in a real browser", () => {
  // Every rule for a phone applies at 320 px, the narrowest. It shows a part of the desktop's page in the same colours,
  // so one scheme is enough there: what the width changes, the sizes, does not depend on it.
  test.each([[1280, 900, ["light", "dark"]], [320, 640, ["dark"]]] as const)("at %i px every page passes axe for WCAG 2.2 AA in light and dark, and never scrolls sideways", async (width, height, schemes) => {
    const page = await newPage({ viewport: { width, height } });
    for (const colorScheme of schemes) {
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
    for (const host of [ORIGIN, "https://htmlgate-site.example.workers.dev"]) await page.route(`${host}/**`, serve);
    await page.goto(`${ORIGIN}/en/?email=a@b.test#install`, { referer: "https://news.example.com/item?u=alice" });
    const given = await page.evaluate(`(() => {
      const { beforeSend, ...options } = window.given;
      const event = (more) => beforeSend({ distinct_id: "d", user_id: "u", session_id: "s", url: location.href, referrer: document.referrer, ...more });
      return [options, event({ props: { source: location.origin + "/x.js?v=1#2" } }), event({ referrer: "https://news.example.com/item?u=alice" }), event({ url: "javascript:1", referrer: "nope:x" }), beforeSend("text")];
    })()`);
    const nobody = { distinct_id: null, user_id: null, session_id: null, url: `${ORIGIN}/en/` };
    expect(given).toEqual([
      { host: "/_glass", project: "htmlgate", persistence: "cookieless", replay: false, flags: false, autocapture: { pageviews: true, clicks: false, errors: true, webVitals: true } },
      { ...nobody, referrer: "https://news.example.com", props: { source: `${ORIGIN}/x.js` } }, { ...nobody, referrer: "https://news.example.com" }, { ...nobody, referrer: null }, null,
    ]);
    // A request for the client's own address would carry the page's address, query included.
    await page.evaluate(`Promise.all([fetch("/_glass/i", { method: "POST", body: "{}" }), navigator.sendBeacon("/_glass/i", "{}")])`);
    await expect.poll(() => calls).toEqual([{ referer: undefined, method: "POST" }, { referer: undefined, method: "POST" }]);
    await page.goto("https://htmlgate-site.example.workers.dev/en/");
    expect(await page.evaluate("[typeof window.glass, typeof window.given]")).toEqual(["object", "undefined"]);
  });

  // A table can spill out of its own column without reaching the viewport's edge, so every board and frame is measured
  // against its container's content box, on both sides of every breakpoint.
  test("at all responsive breakpoints every board and frame fits inside its column", async () => {
    const page = await newPage();
    for (const { path } of PAGES) {
      await page.goto(base + path);
      for (const width of [320, 375, 480, 481, 544, 545, 704, 705, 768, 1023, 1024, 1100, 1120, 1280, 1440]) {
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
  const preview = deployPlan(["--preview"]), live = deployPlan(["--live"]);

  test("a preview is its own Worker on no domain; live always attaches htmlgate.com and www together, so no deploy can drop one", () => {
    expect(preview).toMatchObject({ name: "htmlgate-site-preview", domains: [], args: ["deploy", "-c", "site/wrangler.jsonc", "--name", "htmlgate-site-preview"] });
    expect(live).toMatchObject({ name: "htmlgate-site", domains: [HOST, `www.${HOST}`], args: ["deploy", "-c", "site/wrangler.jsonc", "--name", "htmlgate-site", "--domain", HOST, "--domain", `www.${HOST}`] });
    for (const argv of [[], ["--preview", "--live"], ["--prod"]]) expect(() => deployPlan(argv), argv.join(" ")).toThrow(/--preview or --live/);
  });

  test("a deploy refuses a Worker that is an Instance, and a preview refuses one that serves a domain", () => {
    /** A stand-in for the cf CLI: pages of Workers, then of Access applications. */
    const cf = (workers: unknown, ...apps: unknown[]) => (...args: string[]) => {
      const n = Number(args[args.indexOf("--page") + 1]);
      return args[0] === "workers" ? (n === 1 ? workers : []) : (apps[n - 1] ?? []);
    };
    const serving = (name: string) => [{ name, references: { domains: [{ hostname: HOST }] } }];
    for (const [plan, answers] of [[preview, cf([])], [live, cf(serving("htmlgate-site"))], [preview, cf(serving("htmlgate-site"))]] as const) expect(() => checkTarget(plan, answers)).not.toThrow();
    for (const [plan, answers, why] of [
      [preview, cf(serving("htmlgate-site-preview")), /Custom Domain/],
      [preview, cf([{ name: "htmlgate-site-preview" }], [{ name: "htmlgate: htmlgate-site-preview" }]), /Instance/],
      [live, cf([{ name: "htmlgate-site" }], [{ name: "htmlgate: htmlgate-site" }]), /Instance/],
      [live, cf([], [{ name: "other" }], [{ name: "htmlgate: htmlgate-site" }]), /Instance/],
      [live, cf([{ id: "w9", name: "htmlgate-site" }], [{ name: "custom-app", destinations: [{ type: "worker", worker_id: "w9" }] }]), /Access/],
      // A list that is not a list fails closed.
      [live, cf([], { error: "nope" }), /Access application list/], [live, cf("nope"), /list/],
    ] as const) expect(() => checkTarget(plan, answers)).toThrow(why);
  });

  test("going live needs app.htmlgate.com to answer behind its sign-in, so no visitor lands on a dead link", async () => {
    const answer = (status: number, location?: string) => async () => new Response(null, { status, headers: location ? { location } : {} });
    const login = "/cdn-cgi/access/login/app.htmlgate.com";
    await expect(checkAppGated(answer(302, `https://team.cloudflareaccess.com${login}?kid=x`))).resolves.toBeUndefined();
    for (const other of [
      answer(200), answer(302, "https://evil.example/cloudflareaccess.com"), async () => { throw new Error("getaddrinfo ENOTFOUND"); },
      ...["http://team.cloudflareaccess.com", "https://a.b.cloudflareaccess.com", "https://team.cloudflareaccess.com:8443"].map((team) => answer(302, team + login)),
    ]) await expect(checkAppGated(other)).rejects.toThrow(/app.htmlgate.com/);
  });
});

// Page counts: every page a browser navigates to is counted once, nothing else is, and nothing about the visitor is
// stored. The Worker runs in process; its ASSETS binding is the real asset server, for its redirects, 304s and 404.
describe("page counts", () => {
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

  test("a page writes one point naming it; a missing one counts as 404, without the address asked for", async () => {
    for (const { path } of [...PAGES, ...PRIVACY]) expect((await run(navigation(path))).points).toEqual([{ indexes: [path], blobs: [path, "200", "PT", ""] }]);
    expect((await run(navigation("/reset-password?token=s3cret"))).points).toEqual([{ indexes: ["404"], blobs: ["404", "404", "PT", ""] }]);
  });

  test("text goes as Brotli to who takes it, and a film as it is", async () => {
    const encoding = async (path: string) => (await run(navigation(path, { "accept-encoding": "gzip, br, zstd" }))).res.headers.get("content-encoding");
    expect(await Promise.all(["/", "/style.css", "/missing", "/media/htmlgate-15s.jpg"].map(encoding))).toEqual(["br", "br", "br", null]);
  });

  test("a revisit answered 304 is still a view, and a trailing-slash redirect is not one", async () => {
    const etag = (await run(navigation("/"))).res.headers.get("etag");
    expect(etag).toBeTruthy();
    const again = await run(navigation("/", { "if-none-match": etag! }));
    expect([again.res.status, again.points]).toEqual([304, [{ indexes: ["/"], blobs: ["/", "304", "PT", ""] }]]);
    for (const path of ["/en", "/privacidade", "/en/privacy", "/index.html", "/en/index.html"]) {
      const { res, points } = await run(navigation(path));
      expect([res.status, points], path).toEqual([307, []]);
    }
  });

  test("a point holds only the page, status, country and referring host", async () => {
    const { points } = await run(navigation("/en/?utm_source=mail&email=a@b.test", { referer: "https://news.example.com/item?id=42&u=alice" }));
    expect(points).toEqual([{ indexes: ["/en/"], blobs: ["/en/", "200", "PT", "news.example.com"] }]);
    for (const referer of [`${ORIGIN}/`, "https://www.htmlgate.com/", "android-app://com.example.mail/", "not a URL"]) expect((await run(navigation("/privacidade/", { referer }))).points[0]!.blobs![3]).toBe("");
  });

  test("a frame, a prefetch, a HEAD, a file, a redirect, another host and a client that is no browser write nothing", async () => {
    const elsewhere = (url: string, method = "GET") => new Request(url, { method, headers: { "sec-fetch-dest": "document" } });
    for (const [what, req] of Object.entries({
      "no Fetch Metadata": new Request(`${ORIGIN}/`), iframe: navigation("/", { "sec-fetch-dest": "iframe" }), prefetch: navigation("/en/", { "sec-purpose": "prefetch" }),
      prerender: navigation("/en/", { "sec-purpose": "prefetch;prerender" }), HEAD: elsewhere(`${ORIGIN}/`, "HEAD"), stylesheet: navigation("/style.css", { "sec-fetch-dest": "style" }),
      sitemap: navigation("/sitemap.xml"), www: elsewhere("https://www.htmlgate.com/"), preview: elsewhere("https://htmlgate-site.someone.workers.dev/"), "/app": navigation("/app"),
    })) expect((await run(req)).points, what).toEqual([]);
  });

  test.each(["missing", "throwing"] as const)("with the binding %s, the page and its headers are unchanged", async (mode) => {
    const answers = await Promise.all([run(navigation("/")), run(navigation("/"), mode)]);
    const [control, counted] = answers.map(({ res, body }) => ({ status: res.status, body, headers: Object.fromEntries([...res.headers].filter(([name]) => name !== "date")) }));
    expect(counted).toEqual(control);
    expect(counted!.headers).not.toHaveProperty("set-cookie");
  });
});
