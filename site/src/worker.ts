import { compressed } from "../../src/http";

interface Env {
  ASSETS: Fetcher;
  SITE_ORIGIN: string;
  APP_URL: string;
  PAGE_VIEWS: AnalyticsEngineDataset;
}

const HEADERS: Record<string, string> = {
  "content-security-policy": "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; img-src 'self'; media-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "x-frame-options": "DENY",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  "permissions-policy": "camera=(), geolocation=(), microphone=(), payment=(), usb=(), focus-without-user-activation=()",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "strict-transport-security": "max-age=31536000; includeSubDomains",
  // no-transform: or Cloudflare adds its Web Analytics script, from a host the policy above does not name.
  "cache-control": "public, max-age=300, no-transform",
  vary: "accept-encoding",
};

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const site = new URL(env.SITE_ORIGIN);
    const own = answer(req, url, site, env.APP_URL);
    const found = own ?? await env.ASSETS.fetch(req);
    const res = new Response(found.body, found);
    for (const [name, value] of Object.entries(HEADERS)) res.headers.set(name, value);
    if (own) return res;
    if (url.pathname.startsWith("/media/")) res.headers.set("cross-origin-resource-policy", "cross-origin");
    if (url.hostname !== site.hostname) res.headers.set("x-robots-tag", "noindex");
    else if (req.method === "GET") countView(req, url, res, site, env.PAGE_VIEWS);
    return compressed(req, res);
  },
} satisfies ExportedHandler<Env>;

/** What the Worker answers without an asset. */
function answer(req: Request, url: URL, site: URL, app: string): Response | undefined {
  const redirect = (location: string, status: number) => new Response(null, { status, headers: { location } });
  if (req.method !== "GET" && req.method !== "HEAD") {
    return new Response("Method not allowed\n", { status: 405, headers: { allow: "GET, HEAD", "content-type": "text/plain; charset=utf-8" } });
  }
  if (url.hostname === `www.${site.hostname}`) {
    const to = new URL(site.origin);
    to.pathname = url.pathname;
    to.search = url.search;
    return redirect(to.href, 301);
  }
  return url.pathname === "/app" || url.pathname === "/app/" ? redirect(app, 302) : undefined;
}

function countView(req: Request, url: URL, res: Response, site: URL, dataset: AnalyticsEngineDataset): void {
  // Browsers send Sec-Purpose for speculative prefetch/prerender, which is not a real page view.
  if (req.headers.get("sec-fetch-dest") !== "document" || req.headers.has("sec-purpose")) return;
  if (!res.headers.get("content-type")?.startsWith("text/html")) return;
  try {
    const page = res.status === 404 ? "404" : url.pathname.slice(0, 96);
    const country = String(req.cf?.country ?? "");
    let from = "";
    try {
      const ref = new URL(req.headers.get("referer") ?? "");
      if (ref.protocol === "https:" || ref.protocol === "http:") from = ref.hostname.slice(0, 128);
    } catch {}
    if (from === site.hostname || from === `www.${site.hostname}`) from = "";
    dataset.writeDataPoint({ indexes: [page], blobs: [page, String(res.status), country, from] });
  } catch (e) {
    console.error("page count failed", e);
  }
}
