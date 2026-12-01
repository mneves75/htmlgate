// Extended property-based tests for 9 additional historical bug classes mined from git history
// (zero external PBT dependencies; deterministic seeded xorshift32 PRNG).
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import worker from "../src/index";
import type { Env } from "../src/config";
import { newToken, randomHex, sha256Hex } from "../src/ids";
import { Store, VERSION_FLOOR } from "../src/store";
import { parseApiUrl } from "../packages/cli/src/config";
import { writeZip } from "../packages/cli/src/zip";
import siteWorker from "../site/src/worker";
// @ts-expect-error plain JavaScript module
import { checkSameAccount, isGateRedirect, readInstance } from "../scripts/setup.mjs";
import { fakeEnv } from "./fake-env";
import { AUTHOR, AUD, startInstance, stopAccess, TICKET_KEY, VIEWER } from "./reviewer-beta10-harness";

/** Deterministic PRNG (xorshift32) so failures are 100% reproducible with seed. */
function prng(seed: number) {
  let s = seed >>> 0 || 1;
  const next = () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 0x100000000;
  };
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  const pick = <T>(xs: readonly T[]): T => xs[int(0, xs.length - 1)]!;
  const str = (alphabet: string, min: number, max: number) => {
    const len = int(min, max);
    let out = "";
    for (let i = 0; i < len; i++) out += alphabet[int(0, alphabet.length - 1)]!;
    return out;
  };
  return { next, int, pick, str };
}

const enc = new TextEncoder();
const CLI = join(process.cwd(), "packages/cli/dist/bin.js");
const tempDirs: string[] = [];
const servers: Server[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function startHttpServer(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<string> {
  const s = createServer(handler);
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  servers.push(s);
  return `http://127.0.0.1:${(s.address() as { port: number }).port}`;
}

function runCli(cwd: string, env: Record<string, string>, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, [CLI, ...args], { cwd, env: { PATH: process.env.PATH!, NO_COLOR: "1", ...env } }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : 1) : 0;
      resolve({ code, stdout, stderr });
    });
  });
}

afterAll(async () => {
  await stopAccess();
  for (const s of servers) await new Promise<void>((r) => s.close(() => r()));
  for (const d of tempDirs) rmSync(d, { recursive: true, force: true });
});

describe("extended property tests for historical htmlgate bug classes", () => {
  // 1. HTML-to-PDF head-scan & XLink/base link scrubbing (c1173be, 18065f7, 6d5b9ee)
  test("1. PDF head-scan & XLink/base link scrubbing (c1173be, 18065f7, 6d5b9ee): adversarial HTML never misplaces <base> or weakens PRINT_HEADERS", async () => {
    const rng = prng(0x7a11_0001);
    const inst = await startInstance({ ALLOWLIST: VIEWER });

    const created = await inst.api("POST", "/api/shares?title=PdfPropSite", writeZip([
      { path: "index.html", data: enc.encode("<!doctype html><head></head><body>init</body>") },
      { path: "app.css", data: enc.encode("body{color:black}") },
    ]), inst.zipHeaders);
    expect(created.status).toBe(201);
    const slug = created.json.slug as string;

    const headTagVariants = ["<head>", "<HEAD>", '<head data-x=">">', "<HeAd class='a>b'>"];
    const decoyComments = [
      "<!-- <head> fake -->",
      "<!-- <HEAD data-x='>'> </head> <body> -->",
      "<!-- <script/> <style/> <body/> -->",
    ];
    const decoyAttrs = [
      '<html lang="en" data-a="<head>" data-b=\'x>y\'>',
      '<html data-stop="<script/>" data-head=\'<HEAD>\'>',
      '<div data-fake="<head>"></div>',
    ];
    const stoppers = ["<script/>", "<SCRIPT />", "<style/>", "<Style/>", "<body/>", "<BODY />"];

    for (let trial = 0; trial < 36; trial++) {
      const ws = rng.pick(["", " ", "\n\t "]);
      const doctype = rng.next() < 0.7 ? rng.pick(["<!doctype html>", "<!DOCTYPE html>", '<!DoCtYpE html SYSTEM "about:legacy-compat">']) : "";
      const comment = rng.next() < 0.8 ? rng.pick(decoyComments) : "";
      const attrDecoy = rng.next() < 0.8 ? rng.pick(decoyAttrs) : "";
      const mode = trial % 4;

      let doc = "";
      let expectedBaseAt = 0;
      const svgBody = `<svg><a xlink:href="other.html">x</a></svg><a href="app.css">c</a><script>var decoy = "<head></body>";</script>`;

      if (mode === 0) {
        // Real <head> after comments & quoted attributes: <base> MUST go right after that <head...>.
        const headTag = rng.pick(headTagVariants);
        const prefix = `${ws}${doctype}${comment}${attrDecoy}`;
        doc = `${prefix}${headTag}<link rel="stylesheet" href="app.css"></head><body>${svgBody}<p>t${trial}</p>${rng.next() < 0.5 ? "</body></html>" : ""}`;
        expectedBaseAt = prefix.length + headTag.length;
      } else if (mode === 1) {
        // Self-closing <script/>, <style/>, or <body/> BEFORE a later <head>: head scan MUST stop and fall back to doctype/0!
        const stopper = rng.pick(stoppers);
        const prefix = `${ws}${doctype}`;
        doc = `${prefix}${comment}${attrDecoy}${stopper}<head><title>late</title></head><body>${svgBody}</body></html>`;
        expectedBaseAt = doctype ? ws.length + doctype.length : 0;
      } else if (mode === 2) {
        // Non-empty <script> or <style> containing "<head>" BEFORE any real <head>: scan stops at <script>/<style> opener.
        const tag = rng.pick(["script", "STYLE"]);
        const prefix = `${ws}${doctype}`;
        doc = `${prefix}${comment}<${tag} data-a=">">/* <head> */</${tag}><head></head>${svgBody}`;
        expectedBaseAt = doctype ? ws.length + doctype.length : 0;
      } else {
        // Fragment with no <head>, <body>, or <html> at all.
        doc = `${ws}${doctype}${comment}${attrDecoy}<h1>Frag ${trial}</h1>${svgBody}`;
        expectedBaseAt = doctype ? ws.length + doctype.length : 0;
      }

      const zip = writeZip([
        { path: "index.html", data: enc.encode(doc) },
        { path: "app.css", data: enc.encode("body{color:navy}") },
      ]);
      const putRes = await inst.api("PUT", `/api/shares/${slug}`, zip, inst.zipHeaders);
      expect(putRes.status).toBe(200);
      const ver = putRes.json.latest_version as number;

      const pdfRes = await inst.call(`/s/${slug}/pdf?v=${ver}`, { as: VIEWER });
      expect(pdfRes.status).toBe(200);
      expect(pdfRes.headers.get("location")).toBeNull();
      const csp = pdfRes.headers.get("content-security-policy") ?? "";
      expect(csp).toContain("sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-modals");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).not.toContain("allow-same-origin");
      expect(pdfRes.headers.get("referrer-policy")).toBe("no-referrer");
      expect(pdfRes.headers.get("cache-control")).toBe("no-store");

      const body = await pdfRes.text();
      const baseMatches = [...body.matchAll(/<base data-htmlgate-base href="(\/f\/[A-Za-z0-9_-]+\/)">/g)];
      expect(baseMatches, `trial ${trial} mode ${mode}`).toHaveLength(1);
      const baseTag = baseMatches[0]![0];
      const baseIndex = body.indexOf(baseTag);
      expect(baseIndex, `trial ${trial} mode ${mode}`).toBe(expectedBaseAt);

      // PRINT_HELPER with XLink SVG /f/ scrubbing must be injected and never before expectedBaseAt.
      expect(body).toContain("http://www.w3.org/1999/xlink");
      expect(body).toContain('el.removeAttributeNS(XL,"href")');
      expect(body).toContain("window.print()");
      const helperIndex = body.indexOf("<style data-htmlgate-print>");
      expect(helperIndex).toBeGreaterThan(baseIndex);

      if (trial % 10 === 0) {
        const cssRes = await inst.call(`${baseMatches[0]![1]}app.css`);
        expect(cssRes.status).toBe(200);
        expect(cssRes.headers.get("content-security-policy")).not.toContain("allow-modals");
      }
    }

    // Single-page PDF export injects PRINT_HELPER without <base data-htmlgate-base>
    const pageShare = await inst.api("POST", "/api/shares", { html: "<!doctype html><body><p>ok</p></body>", title: "Page" });
    expect(pageShare.status).toBe(201);
    const pagePdf = await inst.call(`/s/${pageShare.json.slug}/pdf`, { as: VIEWER });
    expect(pagePdf.status).toBe(200);
    const pageBody = await pagePdf.text();
    expect(pageBody).not.toContain("<base data-htmlgate-base");
    expect(pageBody).toContain("data-htmlgate-print");
  });

  // 2. JSON nesting depth & structural token DoS guard (src/api.ts checkJsonShape, mutation #281)
  test("2. checkJsonShape (mutation #281): strings never count toward depth/tokens; depth > 8 or struct > 1000 returns 400 before JSON.parse", async () => {
    const rng = prng(0x7a11_0002);
    const inst = await startInstance();
    const created = await inst.api("POST", "/api/shares", { html: "<p>base</p>", title: "JsonShape" });
    expect(created.status).toBe(201);
    const slug = created.json.slug as string;

    const stringNoises = ['{', '}', '[', ']', ',', ':', '\\"', '\\\\', '\\"{\\"a\\":[1,2]}\\"'];
    // Part A: strings packed with thousands of structural characters MUST pass checkJsonShape; depth === 8 passes checkJsonShape too.
    for (let trial = 0; trial < 30; trial++) {
      let bigHtml = "<p>";
      for (let k = 0; k < 400; k++) bigHtml += rng.pick(stringNoises);
      bigHtml += "</p>";
      const noisyTitle = Array.from({ length: 12 }, () => rng.pick(['{', '}', '[', ']', ',', ':', '"', '\\'])).join("");
      const okRes = await inst.api("POST", "/api/shares", {
        html: bigHtml,
        title: `T${trial}${noisyTitle}`,
        metadata: { k: noisyTitle.slice(0, 32) },
      });
      expect(okRes.status).toBe(201);

      // Depth exactly 8: root { (1) -> extra [ (2..8) -> 1; must pass checkJsonShape and hit parseFields' Unknown field!
      const depth8Payload = `{"html":${JSON.stringify("<p>" + noisyTitle + "</p>")},"title":"ok","extra":${"[".repeat(7)}1${"]".repeat(7)}}`;
      const d8Res = await inst.call("/api/shares", {
        method: "POST",
        headers: { authorization: `Bearer ${inst.token}`, "content-type": "application/json" },
        body: depth8Payload,
      });
      expect(d8Res.status).toBe(400);
      const d8Json = await d8Res.json() as { error: { code: string; message: string } };
      expect(d8Json.error.code).toBe("invalid_arg");
      expect(d8Json.error.message).toContain("Unknown field");
    }

    // Part B: depth > 8 or structural tokens > 1000 MUST reject with invalid_json BEFORE JSON.parse!
    const writeTargets: Array<{ method: string; path: string }> = [
      { method: "POST", path: "/api/shares" },
      { method: "PUT", path: `/api/shares/${slug}` },
      { method: "PATCH", path: `/api/shares/${slug}` },
      { method: "POST", path: `/api/shares/${slug}/visibility` },
    ];
    for (let trial = 0; trial < 40; trial++) {
      const target = writeTargets[trial % writeTargets.length]!;
      let rawBody: string;
      if (trial % 3 === 0) {
        // Depth 9..16 with trailing invalid syntax (proves checkJsonShape triggers before JSON.parse!)
        const depth = rng.int(9, 16);
        let open = "{";
        for (let d = 1; d < depth; d++) open += rng.next() < 0.5 ? `"k":` + "{" : `"k":[`;
        rawBody = open + "INVALID_JSON_AFTER_DEEP_OPEN";
      } else if (trial % 3 === 1) {
        // Valid JSON exceeding MAX_JSON_DEPTH = 8
        const depth = rng.int(9, 14);
        const pad = "[".repeat(depth - 1) + "1" + "]".repeat(depth - 1);
        rawBody = `{"a":${pad}}`;
      } else {
        // Flat JSON exceeding MAX_JSON_STRUCT = 1000 (e.g. 501 pairs -> 1003 structural tokens)
        const pairs = rng.int(501, 600);
        rawBody = "{" + Array.from({ length: pairs }, (_, i) => `"k${i}":1`).join(",") + "}";
      }
      const res = await inst.call(target.path, {
        method: target.method,
        headers: { authorization: `Bearer ${inst.token}`, "content-type": "application/json" },
        body: rawBody,
      });
      expect(res.status).toBe(400);
      const j = await res.json() as { error: { code: string; message: string } };
      expect(j.error.code).toBe("invalid_json");
      expect(j.error.message).toBe("The JSON body is too deeply nested or complex.");
    }

    // Part C: negative depth (mismatched closing bracket)
    const negRes = await inst.call("/api/shares", {
      method: "POST",
      headers: { authorization: `Bearer ${inst.token}`, "content-type": "application/json" },
      body: '{"a":1}}',
    });
    expect(negRes.status).toBe(400);
    expect(((await negRes.json()) as { error: { code: string } }).error.code).toBe("invalid_json");
  });

  // 3. IPv6 /64 network bucketing & IPv4-mapped IPv6 unwrapping (src/index.ts network, mutation #262)
  test("3. IPv6 /64 network bucketing & IPv4-mapped IPv6 unwrapping (mutation #262): identical /64 keys, unwrapped IPv4-mapped, never throws", async () => {
    const rng = prng(0x7a11_0003);
    const fake = fakeEnv();
    const store = new Store(fake.db, fake.bucket);
    const now = 1_800_000_000_000;
    const slug = "NetBucket001";
    await store.createToken("0123456789ab", AUTHOR, "net", await sha256Hex(newToken()), now, now);
    await store.createShare({
      slug, author: AUTHOR, title: "Net", description: null, tags: "{}",
      body: "<p>net</p>", kind: "page", files: null, size: 10, tokenId: "0123456789ab",
      now, limit: 10_000_000, expiry: { at: null, set: false },
    });
    await store.setPublic(AUTHOR, slug, true, "0123456789ab", now);

    const seenKeys: string[] = [];
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException() {} } as unknown as ExecutionContext;
    const env: Env = {
      DB: fake.db,
      BODIES: fake.bucket,
      VIEW_LIMIT: { limit: async ({ key }: { key: string }) => { seenKeys.push(key); return { success: true }; } } as unknown as RateLimit,
      ACCESS_TEAM_URL: "https://team.cloudflareaccess.com",
      ACCESS_AUD: AUD,
      AUTHOR_EMAIL: AUTHOR,
      ALLOWLIST: VIEWER,
      TICKET_KEY,
    };

    const bucketFor = async (addr: string): Promise<{ status: number; key: string }> => {
      const before = seenKeys.length;
      const res = await worker.fetch!(new Request(`https://gate.example.com/p/${slug}`, {
        headers: { "sec-fetch-dest": "document", "cf-connecting-ip": addr },
      }) as never, env, ctx);
      while (pending.length) await Promise.allSettled(pending.splice(0));
      expect(seenKeys.length).toBe(before + 1);
      return { status: res.status, key: seenKeys[before]! };
    };

    const formatFull = (words: number[], upper: boolean, pad: boolean) =>
      words.map((w) => {
        const s = pad ? w.toString(16).padStart(4, "0") : w.toString(16);
        return upper ? s.toUpperCase() : s;
      }).join(":");

    const formatCompressed = (words: number[], upper: boolean) => {
      let bestStart = -1, bestLen = 0, curStart = -1, curLen = 0;
      for (let i = 0; i < 8; i++) {
        if (words[i] === 0) {
          if (curStart === -1) curStart = i;
          curLen++;
          if (curLen > bestLen) { bestStart = curStart; bestLen = curLen; }
        } else {
          curStart = -1; curLen = 0;
        }
      }
      if (bestLen < 2) return formatFull(words, upper, false);
      const left = words.slice(0, bestStart).map((w) => (upper ? w.toString(16).toUpperCase() : w.toString(16))).join(":");
      const right = words.slice(bestStart + bestLen).map((w) => (upper ? w.toString(16).toUpperCase() : w.toString(16))).join(":");
      return `${left}::${right}`;
    };

    for (let trial = 0; trial < 40; trial++) {
      // Force occasional zero words in the /64 prefix to exercise :: compression across the /64 boundary.
      const p1 = [rng.next() < 0.2 ? 0 : rng.int(1, 0xffff), rng.next() < 0.35 ? 0 : rng.int(1, 0xffff), rng.next() < 0.35 ? 0 : rng.int(1, 0xffff), rng.next() < 0.25 ? 0 : rng.int(1, 0xffff)];
      const p2 = [...p1];
      const flipIdx = rng.int(0, 3);
      p2[flipIdx] = (p2[flipIdx]! + rng.int(1, 0xfff0)) & 0xffff;

      const iidA = [0, 0, rng.int(0, 0xffff), rng.int(1, 0xffff)];
      const iidB = [rng.int(1, 0xffff), rng.int(0, 0xffff), 0, 0];
      const aFull = formatFull([...p1, ...iidA], true, true);
      const aComp = formatCompressed([...p1, ...iidA], false);
      const bDiffIid = formatCompressed([...p1, ...iidB], rng.next() < 0.5);
      const diffPrefix = formatCompressed([...p2, ...iidA], false);

      const k1 = await bucketFor(aFull);
      const k2 = await bucketFor(aComp);
      const k3 = await bucketFor(bDiffIid);
      const k4 = await bucketFor(diffPrefix);
      expect(k1.status).toBe(200);
      expect(k1.key).toBe(k2.key);
      expect(k1.key).toBe(k3.key);
      expect(k4.key).not.toBe(k1.key);

      // IPv4-mapped IPv6 unwrapping across dotted, expanded, uppercase, and pure-hex forms
      const o1 = rng.int(0, 255), o2 = rng.int(0, 255), o3 = rng.int(0, 255), o4 = rng.int(0, 255);
      const ipv4 = `${o1}.${o2}.${o3}.${o4}`;
      const expectedV4Key = `${ipv4} ${slug}`;
      const w6 = ((o1 << 8) | o2).toString(16);
      const w7 = ((o3 << 8) | o4).toString(16);
      const forms = [
        ipv4,
        `::ffff:${ipv4}`,
        `::FFFF:${ipv4}`,
        `0:0:0:0:0:ffff:${ipv4}`,
        `0000:0000:0000:0000:0000:FFFF:${ipv4}`,
        `::ffff:${w6}:${w7}`,
      ];
      for (const f of forms) {
        const res = await bucketFor(f);
        expect(res.status).toBe(200);
        expect(res.key, `IPv4-mapped form ${f}`).toBe(expectedV4Key);
      }
    }

    // Malformed addresses must never throw
    const malformed = ["", "::", ":::", "1:2:3::4::5", "zzzz::1", "::ffff:999.0.0.1", "1:2:3:4:5:6:7:8:9:10", "fe80::1%eth0"];
    for (const bad of malformed) {
      const res = await bucketFor(bad);
      expect(res.status).toBe(200);
      expect(typeof res.key).toBe("string");
    }
  });

  // 4. CLI parseApiUrl non-backtracking TOML parsing (mutation #44) & normalizeShareUrl (5017a9e)
  test("4. CLI parseApiUrl (mutation #44) & normalizeShareUrl (5017a9e): linear-time TOML parse and cross-origin/control-char URL rejection", async () => {
    const rng = prng(0x7a11_0004);
    const alnum = "abcdefghijklmnopqrstuvwxyz0123456789";

    for (let trial = 0; trial < 80; trial++) {
      const host = `${rng.str(alnum, 3, 10)}.example.com`;
      const url = `https://${host}`;
      const q = rng.pick(['"', "'"]);
      const padL = " ".repeat(rng.int(0, 4)) + "\t".repeat(rng.int(0, 2));
      const padM = " ".repeat(rng.int(0, 3));
      const comment = rng.next() < 0.5 ? ` # trailing ${rng.str(alnum, 1, 10)}` : "";
      const lines = [
        "# header comment",
        `${padL}other = "ignored"`,
        `${padL}api_url${padM}=${padM}${q}${url}${q}${comment}`,
        "tail = 1",
      ];
      expect(parseApiUrl(lines.join("\n"))).toBe(url);
      expect(parseApiUrl(`# api_url = "${url}"\nother = "${url}"`)).toBeNull();
    }

    // ReDoS adversarial payloads (50,000 whitespace/quote/comment chars): must complete linearly well under 50ms.
    const adversarialToml = [
      " ".repeat(50_000) + 'api_url = "https://gate.example.com"',
      "api_url" + "\t ".repeat(25_000) + '= "https://gate.example.com"',
      'api_url = "https://gate.example.com"' + " ".repeat(50_000) + "# tail",
      'api_url = "unclosed' + " ".repeat(50_000),
      " ".repeat(50_000) + "# only spaces",
    ];
    const t0 = performance.now();
    for (const payload of adversarialToml) {
      const out = parseApiUrl(payload);
      expect(out === "https://gate.example.com" || out === null).toBe(true);
    }
    expect(performance.now() - t0).toBeLessThan(50);

    // normalizeShareUrl tested via built InstanceApi against a real local HTTP server
    const { InstanceApi } = (await import(join(process.cwd(), "packages/cli/dist/api.js"))) as {
      InstanceApi: new (origin: string, token: string) => { getShare: (slug: string) => Promise<{ url: string }> };
    };
    const { CliError } = (await import(join(process.cwd(), "packages/cli/dist/errors.js"))) as {
      CliError: new (...args: never[]) => Error & { code: string };
    };
    let nextUrl = "/s/AbCdEf012345";
    const origin = await startHttpServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        slug: "AbCdEf012345",
        title: "t",
        url: nextUrl,
        public: false,
        metadata: {},
        updated_at: 1_800_000_000_000,
        latest_version: 1,
      }));
    });
    const client = new InstanceApi(origin, "hg_" + "A".repeat(40));

    const hostileUrls = [
      "//evil.example/s/AbCdEf012345",
      "///evil.example/s/AbCdEf012345",
      "/\\evil.example/s/AbCdEf012345",
      "\\/evil.example/s/AbCdEf012345",
      `${origin}\\evil`,
      "/%2f%2fevil.example", // normalized same-origin path vs scheme-relative
      "https://evil.example/s/AbCdEf012345",
      "http://localhost:8787/s/AbCdEf012345",
      `http://user:pass@127.0.0.1:${new URL(origin).port}/s/AbCdEf012345`,
      `http://user@127.0.0.1:${new URL(origin).port}/s/AbCdEf012345`,
      "javascript:alert(1)",
      "data:text/html,<script>",
      "s/AbCdEf012345",
      "",
      "/s/AbCdEf012345\u0000",
      "/s/AbCdEf012345\n",
      "/s/AbCdEf012345\t",
      "/s/AbCdEf012345\u202e",
      "/s/AbCdEf012345\u2066",
      "/s/AbCdEf012345\u0085",
    ];
    for (const bad of hostileUrls) {
      nextUrl = bad;
      // Note: "/%2f%2fevil.example" starts with "/" and resolves on `origin` (safe path on same origin); all others fail.
      if (bad === "/%2f%2fevil.example") {
        const res = await client.getShare("AbCdEf012345");
        expect(new URL(res.url).origin).toBe(origin);
      } else {
        await expect(client.getShare("AbCdEf012345"), `expected rejection for ${JSON.stringify(bad)}`).rejects.toThrow(CliError);
      }
    }

    for (const good of ["/s/AbCdEf012345", "/p/AbCdEf012345", `${origin}/s/AbCdEf012345`]) {
      nextUrl = good;
      const got = await client.getShare("AbCdEf012345");
      expect(new URL(got.url).origin).toBe(origin);
      expect(got.url.startsWith(origin + "/")).toBe(true);
    }
  });

  // 5. Store dueNow() + concurrent emptyTrash() CAS nonce rotation & monotonic due_at (STORE-01, 0008_trash_nonce.sql)
  test("5. dueNow() + concurrent emptyTrash() CAS nonce rotation (STORE-01): stale workers never delete fresher re-ledgered rows", async () => {
    const rng = prng(0x7a11_0005);
    const fake = fakeEnv();
    let clock = 1_800_000_000_000;
    const origPrepare = fake.db.prepare.bind(fake.db);
    const clockedDb = {
      ...fake.db,
      prepare: (sql: string) => origPrepare(sql.replaceAll("CAST(unixepoch('subsec') * 1000 AS INTEGER)", String(clock))),
    } as unknown as D1Database;

    const origDelete = fake.bucket.delete.bind(fake.bucket);
    const gates: Array<() => void> = [];
    let pauseDeletes = false;
    const racingBucket = {
      ...fake.bucket,
      delete: async (keys: string | string[]) => {
        await origDelete(keys);
        if (pauseDeletes) {
          await new Promise<void>((resolve) => {
            gates.push(resolve);
          });
        }
      },
    } as unknown as R2Bucket;

    const store = new Store(clockedDb, racingBucket);
    const dueNow = (key: string, size: number) =>
      (store as unknown as { dueNow: (k: string, s: number) => Promise<void> }).dueNow(key, size);

    for (let round = 0; round < 45; round++) {
      // Clear any leftover state from previous round so each round exercises a clean randomized race scenario
      fake.sqlite.exec("DELETE FROM trash");
      fake.objects.clear();
      gates.length = 0;
      pauseDeletes = true;

      const key = `bodies/Race00000001/obj${round}`;
      const initSize = rng.pick([10, VERSION_FLOOR, VERSION_FLOOR + 500]);
      const initDue = clock;
      await fake.bucket.put(key, "<p>v0</p>");
      fake.sqlite.prepare("INSERT INTO trash (body_key, size, due_at, nonce) VALUES (?, ?, ?, ?)").run(key, initSize, initDue, `n${round}`);

      const w1 = store.emptyTrash();
      const w2 = store.emptyTrash();
      // Wait until both workers have read the snapshot and run bucket.delete()
      while (gates.length < 2) await Promise.resolve();

      const scenario = round % 4;
      if (scenario === 0 || scenario === 1 || scenario === 2) {
        // Re-put R2 object and invoke dueNow under same-ms (0), stale-clock (1), or advancing-clock (2)
        if (scenario === 1) clock -= 50; // stale clock relative to initDue
        else if (scenario === 2) clock += rng.int(1, 200);
        const beforeRow = fake.one<{ due_at: number; size: number; nonce: string }>("SELECT due_at, size, nonce FROM trash WHERE body_key = ?", key);
        const newSize = rng.pick([5, VERSION_FLOOR, initSize + 123]);
        await fake.bucket.put(key, "<p>re-ledgered</p>");
        await dueNow(key, newSize);

        const afterDueNow = fake.one<{ due_at: number; size: number; nonce: string }>("SELECT due_at, size, nonce FROM trash WHERE body_key = ?", key);
        expect(afterDueNow).toBeDefined();
        expect(afterDueNow.nonce).not.toBe(beforeRow.nonce);
        expect(afterDueNow.size).toBe(Math.max(beforeRow.size, newSize, VERSION_FLOOR));
        if (beforeRow.due_at <= clock) {
          expect(afterDueNow.due_at).toBeGreaterThanOrEqual(beforeRow.due_at + 1);
        }

        // Release stale workers in randomized order: neither may delete the refreshed row!
        if (rng.next() < 0.5) {
          gates.shift()!(); await w1;
          gates.shift()!(); await w2;
        } else {
          gates.pop()!(); await w2;
          gates.pop()!(); await w1;
        }
        expect(fake.objects.has(key)).toBe(true);
        const survived = fake.rows<{ body_key: string; nonce: string }>("SELECT body_key, nonce FROM trash WHERE body_key = ?", key);
        expect(survived).toEqual([{ body_key: key, nonce: afterDueNow.nonce }]);
        if (scenario === 1) clock += 50; // restore monotonic clock for next round
      } else {
        // Clean drain with no concurrent dueNow
        gates.shift()!(); await w1;
        gates.shift()!(); await w2;
        expect(fake.objects.has(key)).toBe(false);
        expect(fake.rows("SELECT body_key FROM trash WHERE body_key = ?", key)).toEqual([]);
      }
      clock += 100;
    }
    pauseDeletes = false;
  });

  // 6. handleApi fail-closed write token recheck (e76024d..f9127d9, H2-1 9-commit class)
  test("6. handleApi fail-closed write token recheck (H2-1): revoked tokens always answer 401 and DB recheck failures answer 503", async () => {
    const rng = prng(0x7a11_0006);
    const fake = fakeEnv();
    const store = new Store(fake.db, fake.bucket);
    const now = 1_800_000_000_000;
    const tokId = "0123456789ab";
    const tokSecret = "hg_" + "K".repeat(40);
    await store.createToken(tokId, AUTHOR, "h21", await sha256Hex(tokSecret), now, now);
    const liveSlug = "H21LiveShare";
    const missSlug = "H21MissShare";
    await store.createShare({
      slug: liveSlug, author: AUTHOR, title: "Live", description: null, tags: "{}",
      body: "<p>v1</p>", kind: "page", files: null, size: 10, tokenId: tokId,
      now, limit: 10_000_000, expiry: { at: null, set: false },
    });

    let revokeAfterAuth = false;
    let throwRecheck = false;
    fake.hooks.failFirst = (sql) => throwRecheck && sql.includes("SELECT 1 AS n FROM tokens WHERE id = ? AND revoked_at IS NULL");

    const origBatch = fake.db.batch.bind(fake.db);
    let batchSeq = 0;
    const wrappedDb = {
      ...fake.db,
      batch: async (stmts: Parameters<D1Database["batch"]>[0]) => {
        const res = await origBatch(stmts);
        batchSeq++;
        if (batchSeq === 1 && revokeAfterAuth) {
          // Simulate token revocation arriving immediately after initial useToken/useTokenWithShare succeeds.
          fake.sqlite.prepare("UPDATE tokens SET revoked_at = ? WHERE id = ?").run(now + 1, tokId);
        }
        return res;
      },
    } as unknown as D1Database;

    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException() {} } as unknown as ExecutionContext;
    const routes = ["POST_SHARE", "PUT_SHARE", "PATCH_SHARE", "DELETE_SHARE", "POST_VISIBILITY", "DELETE_TOKEN"] as const;
    const modes = ["missing-share", "bad-json", "empty-patch", "rate-limited", "missing-write-limit", "quota-full", "valid-write"] as const;
    const states = ["live", "revoked-mid-request", "db-recheck-throws"] as const;

    for (let trial = 0; trial < 90; trial++) {
      // Restore token liveness and clean any test mutations
      fake.sqlite.prepare("UPDATE tokens SET revoked_at = NULL WHERE id = ?").run(tokId);
      const beforeShares = fake.rows<{ slug: string; latest_version: number; title: string; public: number; deleted_at: number | null }>(
        "SELECT slug, latest_version, title, public, deleted_at FROM shares ORDER BY slug",
      );

      const route = rng.pick(routes);
      let mode = rng.pick(modes);
      const tokenState = rng.pick(states);
      // Align valid failure modes cleanly with routes that exercise them
      if (route === "DELETE_SHARE" && (mode === "bad-json" || mode === "empty-patch" || mode === "quota-full")) mode = "missing-share";
      if (route === "DELETE_TOKEN" && (mode === "bad-json" || mode === "empty-patch" || mode === "quota-full")) mode = "missing-share";
      if (route === "POST_SHARE" && mode === "missing-share") mode = "quota-full";
      if (route !== "PATCH_SHARE" && mode === "empty-patch") mode = "bad-json";
      if (route === "PATCH_SHARE" && mode === "quota-full") mode = "empty-patch";
      if (route === "POST_VISIBILITY" && mode === "quota-full") mode = "bad-json";

      // Skip success-path assertion for db-recheck-throws because ok responses do not recheck tokenLive
      if (tokenState === "db-recheck-throws" && mode === "valid-write") mode = "rate-limited";

      batchSeq = 0;
      revokeAfterAuth = tokenState === "revoked-mid-request";
      throwRecheck = tokenState === "db-recheck-throws";

      const env: Env = {
        DB: wrappedDb,
        BODIES: fake.bucket,
        WRITE_LIMIT: mode === "missing-write-limit"
          ? undefined
          : ({ limit: async () => ({ success: mode !== "rate-limited" }) } as unknown as RateLimit),
        ACCESS_TEAM_URL: "https://team.cloudflareaccess.com",
        ACCESS_AUD: AUD,
        AUTHOR_EMAIL: AUTHOR,
        ALLOWLIST: VIEWER,
        TICKET_KEY,
        STORAGE_LIMIT_BYTES: mode === "quota-full" ? "1" : "10000000",
      };

      let method = "POST";
      let path = "/api/shares";
      let bodyStr: string | undefined;
      if (route === "POST_SHARE") {
        method = "POST"; path = "/api/shares";
        bodyStr = mode === "bad-json" ? "{bad" : JSON.stringify({ html: "<p>new</p>", title: "New" });
      } else if (route === "PUT_SHARE") {
        method = "PUT"; path = `/api/shares/${mode === "missing-share" ? missSlug : liveSlug}`;
        bodyStr = mode === "bad-json" ? "{bad" : JSON.stringify({ html: "<p>v2</p>" });
      } else if (route === "PATCH_SHARE") {
        method = "PATCH"; path = `/api/shares/${mode === "missing-share" ? missSlug : liveSlug}`;
        bodyStr = mode === "bad-json" ? "{bad" : mode === "empty-patch" ? "{}" : JSON.stringify({ title: "Updated" });
      } else if (route === "DELETE_SHARE") {
        method = "DELETE"; path = `/api/shares/${mode === "missing-share" ? missSlug : liveSlug}`;
      } else if (route === "POST_VISIBILITY") {
        method = "POST"; path = `/api/shares/${mode === "missing-share" ? missSlug : liveSlug}/visibility`;
        bodyStr = mode === "bad-json" ? "{bad" : JSON.stringify({ public: true });
      } else {
        method = "DELETE"; path = `/api/tokens/${mode === "missing-share" ? "ffffffffffff" : tokId}`;
      }

      const res = await worker.fetch!(new Request(`https://gate.example.com${path}`, {
        method,
        headers: {
          authorization: `Bearer ${tokSecret}`,
          ...(bodyStr !== undefined ? { "content-type": "application/json" } : {}),
        },
        body: bodyStr,
      }) as never, env, ctx);
      while (pending.length) await Promise.allSettled(pending.splice(0));

      const parsed = res.status === 204 ? undefined : (await res.json()) as { error?: { code: string } };
      if (tokenState === "revoked-mid-request") {
        expect(res.status, `${route} x ${mode}`).toBe(401);
        expect(parsed?.error?.code).toBe("unauthorized");
        // Zero state mutations may land when token was revoked mid-request!
        const afterShares = fake.rows<{ slug: string; latest_version: number; title: string; public: number; deleted_at: number | null }>(
          "SELECT slug, latest_version, title, public, deleted_at FROM shares ORDER BY slug",
        );
        expect(afterShares).toEqual(beforeShares);
      } else if (tokenState === "db-recheck-throws") {
        expect(res.status, `${route} x ${mode}`).toBe(503);
        expect(parsed?.error?.code).toBe("busy");
      } else {
        const expectedStatus =
          mode === "missing-write-limit" ? 503
            : mode === "rate-limited" ? 429
              : mode === "quota-full" ? 507
                : mode === "missing-share" ? 404
                  : mode === "bad-json" || mode === "empty-patch" ? 400
                    : route === "POST_SHARE" ? 201
                      : route === "DELETE_SHARE" || route === "DELETE_TOKEN" ? 204 : 200;
        expect(res.status, `${route} x ${mode}`).toBe(expectedStatus);
        // Restore live share if valid DELETE_SHARE deleted it, or delete newly created share
        if (mode === "valid-write") {
          fake.sqlite.prepare("UPDATE shares SET deleted_at = NULL, title = 'Live', public = 0 WHERE slug = ?").run(liveSlug);
          if (route === "POST_SHARE") fake.sqlite.prepare("DELETE FROM shares WHERE slug != ?").run(liveSlug);
        }
      }
    }
  });

  // 7. setup.mjs readInstance, checkSameAccount, isGateRedirect (2515131, d14c69f, c5e4d21)
  test("7. setup.mjs (2515131, d14c69f, c5e4d21): non-ASCII emails rejected, account mismatches blocked, spoofed Access redirects fail", () => {
    const rng = prng(0x7a11_0007);
    const dir = makeTempDir("htmlgate-setup-prop-");
    const nonAsciiCapitals = ["\u0130", "\u212a", "\u00c9", "\u0391", "\u0410", "\u1e9e"];
    const letters = "abcdefghijklmnopqrstuvwxyz";

    // 7a. readInstance
    for (let trial = 0; trial < 60; trial++) {
      const cfgPath = join(dir, `inst-${trial}.json`);
      const name = `${rng.str(letters, 1, 5)}-${rng.int(1, 999)}`;
      const local = rng.str(letters, 3, 8);
      const mixedAuthor = [...`${local}@Example.COM`].map((c) => (rng.next() < 0.5 ? c.toUpperCase() : c)).join("");
      writeFileSync(cfgPath, JSON.stringify({
        name,
        authorEmail: mixedAuthor,
        allowlist: ["Viewer@Example.COM", mixedAuthor],
        domain: `  Sub.${rng.str(letters, 3, 6)}.COM  `,
      }));
      const parsed = readInstance(cfgPath);
      expect(parsed.author).toBe(`${local}@example.com`);
      expect(parsed.allowlist).toEqual([`${local}@example.com`, "viewer@example.com"]);
      expect(parsed.domain).toMatch(/^sub\.[a-z]+\.com$/);

      // Whitespace inside allowlist email must throw
      writeFileSync(cfgPath, JSON.stringify({ name, authorEmail: "ok@example.com", allowlist: ["  viewer@example.com  "] }));
      expect(() => readInstance(cfgPath)).toThrow();

      // Non-ASCII capital in authorEmail or allowlist MUST throw
      const badUni = `${local}${rng.pick(nonAsciiCapitals)}@example.com`;
      writeFileSync(cfgPath, JSON.stringify({ name, authorEmail: badUni, allowlist: [] }));
      expect(() => readInstance(cfgPath)).toThrow(/lowercase/i);

      writeFileSync(cfgPath, JSON.stringify({ name, authorEmail: "ok@example.com", allowlist: [badUni] }));
      expect(() => readInstance(cfgPath)).toThrow(/lowercase/i);

      // Reserved worker names and invalid names/domains MUST throw
      const badName = rng.pick(["htmlgate-site", "htmlgate-site-preview", "-bad", "UPPER", "a_b", "x".repeat(54)]);
      writeFileSync(cfgPath, JSON.stringify({ name: badName, authorEmail: "ok@example.com", allowlist: [] }));
      expect(() => readInstance(cfgPath)).toThrow();

      const badDomain = rng.pick(["https://a.example", "a.example/path", "localhost", "bad..example", "a".repeat(250) + ".com"]);
      writeFileSync(cfgPath, JSON.stringify({ name, authorEmail: "ok@example.com", allowlist: [], domain: badDomain }));
      expect(() => readInstance(cfgPath)).toThrow();
    }

    // 7b. checkSameAccount
    for (let trial = 0; trial < 60; trial++) {
      const a1 = `acc-${rng.str(letters, 4, 8)}`;
      const a2 = `acc-${rng.str(letters, 4, 8)}-other`;
      expect(checkSameAccount(
        { loggedIn: true, accounts: [{ id: a1, name: "A1" }] },
        { tokenValid: true, accounts: [{ id: a1, name: "A1" }] },
        {},
      )).toBe(a1);

      expect(checkSameAccount(
        { loggedIn: true, accounts: [{ id: a1, name: "A1" }, { id: a2, name: "A2" }] },
        { tokenValid: true, accounts: [{ id: a2, name: "A2" }] },
        { CLOUDFLARE_ACCOUNT_ID: a2 },
      )).toBe(a2);

      // Ambiguous multi-account without env, or cf multi-account, or mismatched accounts MUST throw
      expect(() => checkSameAccount(
        { loggedIn: true, accounts: [{ id: a1, name: "A1" }, { id: a2, name: "A2" }] },
        { tokenValid: true, accounts: [{ id: a1, name: "A1" }] },
        {},
      )).toThrow();
      expect(() => checkSameAccount(
        { loggedIn: true, accounts: [{ id: a1, name: "A1" }] },
        { tokenValid: true, accounts: [{ id: a1, name: "A1" }, { id: a2, name: "A2" }] },
        {},
      )).toThrow();
      expect(() => checkSameAccount(
        { loggedIn: true, accounts: [{ id: a1, name: "A1" }] },
        { tokenValid: true, accounts: [{ id: a2, name: "A2" }] },
        {},
      )).toThrow();
      expect(() => checkSameAccount(
        { loggedIn: false, accounts: [{ id: a1 }] },
        { tokenValid: true, accounts: [{ id: a1 }] },
        {},
      )).toThrow();
      expect(() => checkSameAccount(
        { loggedIn: true, accounts: [{ id: a1 }] },
        { tokenValid: false, accounts: [{ id: a1 }] },
        {},
      )).toThrow();
    }

    // 7c. isGateRedirect
    const teamUrl = "https://team.cloudflareaccess.com";
    const aud = "aud-xyz-123";
    const host = "gate.example.com";
    expect(isGateRedirect(302, `${teamUrl}/cdn-cgi/access/login/${host}?kid=${aud}&redirect_url=%2F`, { teamUrl, aud, host })).toBe(true);
    const spoofedRedirects: Array<[number, string | null]> = [
      [200, `${teamUrl}/cdn-cgi/access/login/${host}?kid=${aud}`],
      [301, `${teamUrl}/cdn-cgi/access/login/${host}?kid=${aud}`],
      [302, null],
      [302, "not-a-url"],
      [302, `https://evil.com/cdn-cgi/access/login/${host}?kid=${aud}`],
      [302, `http://team.cloudflareaccess.com/cdn-cgi/access/login/${host}?kid=${aud}`],
      [302, `${teamUrl}:8443/cdn-cgi/access/login/${host}?kid=${aud}`],
      [302, `${teamUrl}.evil.com/cdn-cgi/access/login/${host}?kid=${aud}`],
      [302, `https://evil.com\\@team.cloudflareaccess.com/cdn-cgi/access/login/${host}?kid=${aud}`],
      [302, `${teamUrl}/cdn-cgi/access/login/${host}?kid=wrong`],
      [302, `${teamUrl}/cdn-cgi/access/login/${host}#kid=${aud}`],
      [302, `${teamUrl}/cdn-cgi/access/login/other.example.com?kid=${aud}`],
      [302, `https://user:pass@team.cloudflareaccess.com/cdn-cgi/access/login/${host}?kid=${aud}`],
      [302, `${teamUrl}/cdn-cgi/access/login/${host}/extra?kid=${aud}`],
      [302, `${teamUrl}/cdn-cgi/access/login/${host}.evil?kid=${aud}`],
    ];
    for (const [st, loc] of spoofedRedirects) {
      expect(isGateRedirect(st, loc, { teamUrl, aud, host }), `expected false for ${st} ${loc}`).toBe(false);
    }
  });

  // 8. Landing site/src/worker.ts www. open-redirect & method/header invariants
  test("8. site/src/worker.ts: www. redirect never crosses origins; non-GET/HEAD 405; strict headers on every response", async () => {
    const rng = prng(0x7a11_0008);
    const siteEnv = {
      ASSETS: { fetch: async () => new Response("ok", { status: 200, headers: { "content-type": "text/html" } }) } as unknown as Fetcher,
      SITE_ORIGIN: "https://htmlgate.com",
      APP_URL: "https://app.htmlgate.com/",
      PAGE_VIEWS: { writeDataPoint() {} } as unknown as AnalyticsEngineDataset,
    };

    const hostilePaths = [
      "//evil.com",
      "//evil.com/phish?next=1",
      "/\\evil.com",
      "/%2f%2fevil.com",
      "///evil.com/a",
      "/@evil.com",
      "/app",
      "/app/",
      "/media/htmlgate-15s.jpg",
      "/en/",
      "/",
    ];
    const hosts = [
      "www.htmlgate.com",
      "htmlgate.com",
      "www.htmlgate.com.evil.com",
      "www.evil.com",
      "htmlgate-site-preview.workers.dev",
    ];
    const methods = ["GET", "HEAD", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"];

    for (let trial = 0; trial < 120; trial++) {
      const host = rng.pick(hosts);
      const path = rng.pick(hostilePaths);
      const method = rng.pick(methods);
      const res = await siteWorker.fetch(new Request(`https://${host}${path}`, { method }), siteEnv);

      // Strict security headers MUST exist on EVERY response (200, 301, 302, 405)
      expect(res.headers.get("content-security-policy")).toBe(
        "default-src 'none'; style-src 'self'; img-src 'self'; media-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      );
      expect(res.headers.get("strict-transport-security")).toBe("max-age=31536000; includeSubDomains");
      expect(res.headers.get("x-frame-options")).toBe("DENY");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("cross-origin-opener-policy")).toBe("same-origin");
      expect(res.headers.get("permissions-policy")).toContain("camera=()");

      if (method !== "GET" && method !== "HEAD") {
        expect(res.status).toBe(405);
        expect(res.headers.get("allow")).toBe("GET, HEAD");
        continue;
      }

      if (host === "www.htmlgate.com") {
        expect(res.status).toBe(301);
        const loc = res.headers.get("location")!;
        expect(new URL(loc).origin).toBe("https://htmlgate.com");
      } else if (path === "/app" || path === "/app/") {
        expect(res.status).toBe(302);
        expect(res.headers.get("location")).toBe("https://app.htmlgate.com/");
      } else {
        expect(res.status).toBe(200);
        expect(res.headers.get("location")).toBeNull();
        expect(res.headers.get("x-robots-tag")).toBe(host === "htmlgate.com" ? null : "noindex");
        expect(res.headers.get("cross-origin-resource-policy")).toBe(path.startsWith("/media/") ? "cross-origin" : "same-origin");
      }
    }
  });

  // 9. CLI listShares / terminal table / redact & printable (H4-1, 9e6df7a, 531d7cd)
  test("9. CLI listShares/table/redact/printable (H4-1): tokens always redacted, escapes/bidi stripped, column widths capped", async () => {
    const rng = prng(0x7a11_0009);
    const alnum = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    const tokChars = alnum;
    const dir = makeTempDir("htmlgate-cli-prop-");

    const adversarialChars = [
      "\u001b[31m",
      "\u001b]0;pwn\u0007",
      "\u0000",
      "\u0008",
      "\u000b",
      "\u007f",
      "\u0085",
      "\u009b",
      "\u061c",
      "\u200e",
      "\u200f",
      "\u202a",
      "\u202e",
      "\u2066",
      "\u2069",
      "\t",
      "\n",
      "\r",
    ];
    const mkToken = () => "hg_" + rng.str(tokChars, 40, 40);
    const authToken = mkToken();
    const embeddedTokens: string[] = [];

    const shares = Array.from({ length: 24 }, (_, idx) => {
      const t = mkToken();
      embeddedTokens.push(t);
      const noise = Array.from({ length: 5 }, () => rng.pick(adversarialChars)).join("");
      const longPad = idx === 0 ? "W".repeat(4000) : "";
      return {
        slug: `CliProp${String(idx).padStart(5, "0")}`,
        title: `T${idx}${noise}${t}${longPad}`,
        url: `/s/CliProp${String(idx).padStart(5, "0")}`,
        public: idx % 2 === 0,
        metadata: {},
        updated_at: 1_800_000_000_000 + idx * 1000,
        latest_version: 1,
      };
    });

    const tokenRows = Array.from({ length: 8 }, (_, idx) => {
      const t = mkToken();
      embeddedTokens.push(t);
      const noise = Array.from({ length: 4 }, () => rng.pick(adversarialChars)).join("");
      return {
        id: idx.toString(16).padStart(12, "0"),
        name: (idx === 0 ? "X".repeat(4000) : "tok") + noise + t,
        created_at: 1_800_000_000_000,
        last_used_at: null,
        revoked_at: null,
      };
    });

    let errMode = false;
    const origin = await startHttpServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      if (errMode) {
        const errTok = mkToken();
        embeddedTokens.push(errTok);
        res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({
          error: { code: "server_error", message: `boom\n\t\u001b[31m\u202e${errTok}\u0007` },
        }));
        return;
      }
      if (u.pathname === "/api/tokens") {
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: tokenRows }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        data: shares,
        pagination: { page: 1, page_size: 200, total: shares.length, total_pages: 1 },
      }));
    });

    const cliEnv = { HOME: dir, HTMLGATE_URL: origin, HTMLGATE_TOKEN: authToken };
    const DISALLOWED_TEXT = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
    const RAW_TOKEN = /hg_[A-Za-z0-9]{40}/;

    // 1. list --output text: single line per share, no raw tokens, no control/bidi chars
    const listText = await runCli(dir, cliEnv, ["--output", "text", "list"]);
    expect(listText.code, listText.stderr).toBe(0);
    expect(RAW_TOKEN.test(listText.stdout)).toBe(false);
    expect(listText.stdout).toContain("hg_…");
    expect(DISALLOWED_TEXT.test(listText.stdout)).toBe(false);
    expect(listText.stdout.trimEnd().split("\n")).toHaveLength(shares.length);

    // 2. tokens list --output text: invokes table() with MAX_COLUMN_WIDTH=200 (compact rows despite 4000-char cell)
    const tokText = await runCli(dir, cliEnv, ["--output", "text", "tokens", "list"]);
    expect(tokText.code, tokText.stderr).toBe(0);
    expect(RAW_TOKEN.test(tokText.stdout)).toBe(false);
    expect(DISALLOWED_TEXT.test(tokText.stdout)).toBe(false);
    const tokLines = tokText.stdout.trimEnd().split("\n");
    expect(tokLines).toHaveLength(tokenRows.length + 1);
    // Rows 2..N are NOT padded to the 4000-char cell in row 1!
    for (const line of tokLines.slice(2)) {
      expect(line.length).toBeLessThan(300);
    }

    // 3. list --output json: safeJson escapes C1 & bidi controls, redact scrubs all tokens
    const listJson = await runCli(dir, cliEnv, ["--output", "json", "list"]);
    expect(listJson.code, listJson.stderr).toBe(0);
    expect(RAW_TOKEN.test(listJson.stdout)).toBe(false);
    expect(/[\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(listJson.stdout)).toBe(false);
    expect(listJson.stdout).toContain("\\u202e");

    // 4. Error path in text mode: redacted, single-line, stripped of control/bidi chars
    errMode = true;
    const errText = await runCli(dir, cliEnv, ["--output", "text", "list"]);
    expect(errText.code).toBe(8);
    expect(RAW_TOKEN.test(errText.stderr)).toBe(false);
    expect(errText.stderr).toContain("hg_…");
    expect(DISALLOWED_TEXT.test(errText.stderr)).toBe(false);
    expect(errText.stderr.trimEnd().split("\n")).toHaveLength(1);
  });
});
