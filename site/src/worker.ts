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
  "cache-control": "public, max-age=300",
};

const HEADER_ENTRIES = Object.entries(HEADERS);

let cachedSiteOrigin: string | undefined;
let cachedSite: URL | undefined;
function siteUrl(origin: string): URL {
  if (cachedSite !== undefined && cachedSiteOrigin === origin) return cachedSite;
  cachedSite = new URL(origin);
  cachedSiteOrigin = origin;
  return cachedSite;
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    if (req.method !== "GET" && req.method !== "HEAD") {
      return withHeaders(new Response("Method not allowed\n", { status: 405, headers: { allow: "GET, HEAD", "content-type": "text/plain; charset=utf-8" } }));
    }
    const url = new URL(req.url);
    const site = siteUrl(env.SITE_ORIGIN);
    if (url.hostname === `www.${site.hostname}`) {
      const to = new URL(site.origin);
      to.pathname = url.pathname;
      to.search = url.search;
      return redirect(to.href, 301);
    }
    if (url.pathname === "/app" || url.pathname === "/app/") return redirect(env.APP_URL, 302);

    const res = withHeaders(await env.ASSETS.fetch(req));
    if (url.pathname.startsWith("/media/")) res.headers.set("cross-origin-resource-policy", "cross-origin");
    if (url.hostname !== site.hostname) res.headers.set("x-robots-tag", "noindex");
    else if (req.method === "GET") countView(req, url, res, site, env.PAGE_VIEWS);
    return res;
  },
} satisfies ExportedHandler<Env>;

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

function redirect(location: string, status: 301 | 302): Response {
  return withHeaders(new Response(null, { status, headers: { location } }));
}

function withHeaders(res: Response): Response {
  const out = new Response(res.body, res);
  for (const [k, v] of HEADER_ENTRIES) out.headers.set(k, v);
  return out;
}
