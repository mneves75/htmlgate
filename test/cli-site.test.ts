// The CLI's side of a publish, without an Instance: what it reads from a page, a folder or a .zip and by which paths, what
// it warns about, how it reads `--expires`, and what it sends for a folder.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { describe, expect, test } from "vitest";
import { InstanceApi } from "../packages/cli/src/api";
import { CliError, exitCodeFor } from "../packages/cli/src/errors";
import { loadPublishable, parseExpires, readUnchanged, type SiteFile } from "../packages/cli/src/files";
import { writeFiles } from "./fixtures/write-files";
import { writeZip } from "./fixtures/zip";
import { answerJson, runCli, standIn, tempDir, TOKEN } from "./run-cli";

const root = tempDir("site");

const folder = (name: string, files: Record<string, string>) => writeFiles(join(root, name), files);
const paths = async (dir: string) => ((await loadPublishable(dir)).content as { files: SiteFile[] }).files.map((f) => f.path);

async function refusal(path: string): Promise<CliError> {
  const e = await loadPublishable(path).then(() => null, (x: unknown) => x);
  expect(e).toBeInstanceOf(CliError);
  return e as CliError;
}

describe("publishing a folder", () => {
  test("reads its files, leaving out dotfiles and __MACOSX, and accepts a trailing slash on the folder path", async () => {
    const dir = folder("site", {
      "index.html": "<!doctype html><title>t</title>", "css/a.css": "p{}", "css-reset.css": "body{}", ".fixture-note": "local note", ".env": "SECRET=1", ".git/config": "x", "img/.DS_Store": "x", "__MACOSX/._index.html": "junk",
    });
    expect(await paths(dir + "/")).toEqual(["css/a.css", "css-reset.css", "index.html"]);
  });

  test("applies one scan budget across folders, including ignored and empty entries", async () => {
    const dir = folder("scan-limit", { "index.html": "x", "assets/a.txt": "a" });
    for (let n = 0; n < 4093; n++) mkdirSync(join(dir, "assets", ".entry-" + n));
    expect(await paths(dir)).toHaveLength(2);
    mkdirSync(join(dir, "empty"));
    expect((await refusal(dir)).code).toBe("file_too_large");
  });

  test("applies the 512-byte relative path limit to empty directories", async () => {
    const dir = folder("path-limit", { "index.html": "x" });
    const prefix = join("a".repeat(200), "b".repeat(200));
    mkdirSync(join(dir, prefix, "é".repeat(55)), { recursive: true });
    expect(await paths(dir)).toEqual(["index.html"]);
    mkdirSync(join(dir, prefix, "é".repeat(55) + "x"));
    expect((await refusal(dir)).code).toBe("site_invalid");
  });

  test("refuses a symbolic link anywhere inside it", async () => {
    const dir = folder("linked", { "index.html": "x", "sub/a.txt": "a" });
    symlinkSync("/etc/hosts", join(dir, "sub", "hosts"));
    const e = await refusal(dir);
    expect(e.code).toBe("unsafe_path");
    expect(e.message).toContain("symbolic link");
  });

  test("refuses a folder without index.html at its top", async () => {
    expect((await refusal(folder("noindex", { "page.html": "x" }))).code).toBe("site_invalid");
  });

  test("sends a .zip as it is, and a page as HTML", async () => {
    const zip = writeZip([{ path: "index.html", data: new TextEncoder().encode("x") }]);
    writeFileSync(join(root, "ready.zip"), zip);
    expect((await loadPublishable(join(root, "ready.zip"))).content).toEqual({ kind: "site", zip });
    writeFileSync(join(root, "page.html"), "\ufeff<p>olá</p>");
    expect((await loadPublishable(join(root, "page.html"))).content).toEqual({ kind: "page", html: "\ufeff<p>olá</p>" });
    // Read as UTF-8 it would be published with another letter in place of the accented one.
    writeFileSync(join(root, "latin1.html"), Buffer.from("<p>olá</p>", "latin1"));
    const latin1 = await refusal(join(root, "latin1.html"));
    // The file is there, so this is not the exit code of one that is missing.
    expect([latin1.code, exitCodeFor(latin1.code)]).toEqual(["invalid_arg", 7]);
  });
});

describe("a path", () => {
  const read = (path: string) => loadPublishable(path).then(({ content }) => (content as { html: string }).html, (e: CliError) => e.code);

  test("to a real file is read however it is spelled, and from a folder reached through a link", async () => {
    const dir = folder("spelled", { "page.html": "<p>top", "sub dir/relatório ✓.html": "<p>sub" });
    expect(await Promise.all([`${dir}/./page.html`, `${dir}/sub dir/../page.html`, `${dir}/sub dir/relatório ✓.html`].map(read))).toEqual(["<p>top", "<p>top", "<p>sub"]);
    symlinkSync(dir, join(root, "to-spelled"));
    const s = await standIn((req, res) => { req.resume(); answerJson(res, 201, { slug: "Share0000001", title: "t", url: "/s/1", public: false, updated_at: 1 }); });
    expect((await runCli(join(root, "to-spelled"), { HOME: root, HTMLGATE_URL: s.url, HTMLGATE_TOKEN: TOKEN }, ["publish", "sub dir/../page.html"])).code).toBe(0);
    // An unreadable file is there: the CLI must not say that it is missing.
    writeFileSync(join(dir, "secret.html"), "x", { mode: 0o000 });
    if (process.getuid?.() !== 0) expect(await read(join(dir, "secret.html"))).toBe("file_unreadable");
  });

  test("under /tmp, itself a link on a Mac, is a real one", async () => {
    const dir = writeFiles(tempDir("tmp", "/tmp"), { "page.html": "<p>x" });
    symlinkSync(join(dir, "page.html"), join(dir, "alias.html"));
    expect([await read(join(dir, "page.html")), await read(join(dir, "alias.html"))]).toEqual(["<p>x", "unsafe_path"]);
  });

  test("through a link is refused, inside the project or outside it, whatever its spelling, and nothing is sent", async () => {
    const outside = folder("outside", { credentials: "SECRET", "real/page.html": "<p>x" });
    symlinkSync(join(outside, "real"), join(outside, "alias"));
    const dir = folder("Linking", { "real.html": "<p>real", "build/c/page.html": "<p>inside" });
    for (const [to, link] of [[join(outside, "credentials"), "leak.html"], [join(dir, "real.html"), "alias.html"], [outside, "output"], [join(dir, "build"), "latest"], [join(dir, "build"), "dirlink.html"], [join(dir, "nowhere"), "dangling.html"]] as const) {
      symlinkSync(to, join(dir, link));
    }
    const refused = [...["leak.html", "alias.html", "output/credentials", "latest/c/page.html", `../${basename(dir)}/leak.html`, "dirlink.html", "dangling.html"].map((path) => `${dir}/${path}`), join(outside, "alias/page.html")];
    // A case-insensitive file system (macOS by default) reaches the same file with other capitals.
    if (process.platform === "darwin") refused.push(join(dir, "LEAK.html"), join(dir.toUpperCase(), "leak.html"));
    expect(await Promise.all(refused.map(async (path) => [path, await read(path)]))).toEqual(refused.map((path) => [path, "unsafe_path"]));
    expect(await Promise.all([join(dir, "real.html"), join(dir, "build/c/page.html"), join(outside, "real/page.html")].map(read))).toEqual(["<p>real", "<p>inside", "<p>x"]);
    const s = await standIn((_req, res) => answerJson(res, 200, {}));
    const r = await runCli(dir, { HOME: root, HTMLGATE_URL: s.url, HTMLGATE_TOKEN: TOKEN }, ["publish", "output/credentials"]);
    expect([r.code, r.err?.code, s.hits.length]).toEqual([7, "unsafe_path", 0]);
  });

  test("to a FIFO is refused at once instead of waited on", async () => {
    execFileSync("mkfifo", [join(root, "fifo.html")]);
    expect(await runCli(root, { HOME: root, HTMLGATE_URL: "http://127.0.0.1:9", HTMLGATE_TOKEN: TOKEN }, ["publish", "fifo.html"], { timeout: 10_000 })).toMatchObject({ killed: false, code: 4 });
  });

  test("to a file that changed since the folder was scanned is refused, though its size is the same", async () => {
    const dir = folder("changing", { "index.html": "<p>v1" });
    const { files } = (await loadPublishable(dir)).content as { files: SiteFile[] };
    writeFileSync(join(dir, "index.html"), "<p>v2");
    await expect(readUnchanged(files[0]!)).rejects.toMatchObject({ code: "file_changed" });
  });
});

describe("what cannot work in a Share is said before it is sent", () => {
  test("an address outside it, a file that is not in it, and the browser's storage; nothing else", async () => {
    const dir = folder("warn", {
      "index.html": `<base target="_blank"><!-- <img src="old.png"> --><p>localStorage</p><img data-src="late.png" src="caf%C3%A9.png"><img src="../css/a.css">
        <script>el.innerHTML = '<img src="' + name + '">';</script><link rel="stylesheet" href="/css/a.css"><link href=css/a.css><script src='js/app.js?v=2'></script><a href="docs/">d</a><a href="#top">t</a>
        <a href="https://example.com/x">w</a><a href="//cdn.example.com/x">c</a><a href="mailto:a@example.com">m</a><img src="data:image/png;base64,AA"><a href="{{ next }}">n</a><a href="my%20notes.html">s</a>`,
      "my notes.html": "x",
      "cafe\u0301.png": "x",
      "docs/index.html": `<a href="/docs/">here</a><a href="../index.html">up</a>`,
      "css/a.css": `p { background: url(../none.png) } i { background: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg'/>") }`,
      "js/app.js": `const order = localStorage.getItem("order"); a.href = "/anywhere";`,
    });
    expect((await loadPublishable(dir)).warnings).toEqual([
      "css/a.css refers to ../none.png, which is not in the Share.",
      "docs/index.html refers to /docs/, which is outside the Share. Use index.html.",
      "index.html refers to ../css/a.css, which is outside the Share. Use css/a.css.",
      "index.html refers to /css/a.css, which is outside the Share. Use css/a.css.",
      "js/app.js uses localStorage. A Share has no storage or cookies: the script stops there unless it catches the error.",
    ]);
  });

  test("a page sent without the files beside it", async () => {
    writeFileSync(join(root, "alone.html"), `<link href="css/a.css"><a href="#x">x</a><script>document.cookie</script>`);
    expect((await loadPublishable(join(root, "alone.html"))).warnings).toEqual([
      "alone.html refers to css/a.css, which is not in the Share. Publish its folder instead of the page alone.",
      "alone.html uses document.cookie. A Share has no storage or cookies: the script stops there unless it catches the error.",
    ]);
  });

  test("whether it may have scripts, which only a browser can run", async () => {
    const scripted = async (name: string, files: Record<string, string>) => (await loadPublishable(folder(name, files))).scripted;
    const still = `<!-- <script>a()</script> --><p>javascript<script type='application/ld+json'>{"a": 1}</script><pre>&lt;a onclick="a()"></pre>`;
    expect(await scripted("unscripted", { "index.html": still })).toBe(false);
    expect(await scripted("handler", { "index.html": "<p>x</p><img alt=x\n  onerror=draw()>" })).toBe(true);
    expect(await scripted("elsewhere", { "index.html": "<p>x</p><SCRIPT src='https://example.com/a.js'></SCRIPT>" })).toBe(true);
    expect(await scripted("file", { "index.html": "<p>x", "js/app.js": "draw()" })).toBe(true);
  });

  test("storage that a handler in the markup asks for, and not the name of it in data or in an example", async () => {
    const said = async (name: string, html: string) => (await loadPublishable(folder(name, { "index.html": html }))).warnings;
    const uses = (what: string) => [`index.html uses ${what}. A Share has no storage or cookies: the script stops there unless it catches the error.`];
    expect(await said("onload", '<body class="a" onload="localStorage.getItem(1)">')).toEqual(uses("localStorage"));
    expect(await said("onclick", "<button onclick='if (a > 1) sessionStorage.clear()'>x</button>")).toEqual(uses("sessionStorage"));
    expect(await said("after", '<a title="a > b" onclick="localStorage.clear()">x</a>')).toEqual(uses("localStorage"));
    expect(await said("quoted", '<a title="write onclick=localStorage.clear()">x</a>')).toEqual([]);
    expect(await said("babel", '<script type="text/babel">localStorage.a = 1</script>')).toEqual(uses("localStorage"));
    expect(await said("data", '<script id="d" type="application/json">{"name": "localStorage"}</script><pre>&lt;body onload="localStorage.a"></pre>')).toEqual([]);
  });

  test("five of them, and how many more", async () => {
    const links = Array.from({ length: 8 }, (_, n) => `<img src="/${n}.png">`).join("");
    const { warnings } = await loadPublishable(folder("many", { "index.html": links }));
    expect([warnings.length, warnings.at(-1)]).toEqual([6, "And 3 more like these."]);
  });

  test("from the base that the page sets", async () => {
    const said = async (name: string, base: string, more = "") =>
      (await loadPublishable(folder(name, { "index.html": `${base}<img src="a.png"><img src="b.png">${more}`, "docs/a.png": "x", "docs/b.png": "x", "logo.png": "x" }))).warnings;
    expect(await said("base-away", '<base href="https://example.com/">')).toEqual([]);
    expect(await said("base-in", "<base href='docs/'>", '<img src="c.png">')).toEqual(["index.html refers to c.png, which is not in the Share."]);
    expect(await said("base-from", "<base href='docs/x'>", '<img src="/logo.png">')).toEqual(["index.html refers to /logo.png, which is outside the Share. Use ../logo.png."]);
    expect(await said("base-top", '<base target="_self" href="/">')).toEqual(["index.html sets its base to /, which is outside the Share: none of its relative addresses work."]);
  });
});

describe("sending a folder", () => {
  /** An Instance that tells every request once to slow down, then answers the check with `check`. */
  async function send(check: unknown) {
    const dir = folder("send", { "index.html": "<p>one", "copy.html": "<p>one", "b.txt": "two" });
    const requests: string[] = [];
    let manifest: unknown;
    const { url } = await standIn((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c)).on("end", () => {
        const line = `${req.method} ${req.url}`;
        const again = requests.includes(line);
        requests.push(line);
        if (req.url === "/api/shares") manifest = JSON.parse(gunzipSync(Buffer.concat(chunks)).toString("utf8"));
        res.writeHead(again ? 200 : 429, { "content-type": "application/json", "retry-after": "0" });
        res.end(JSON.stringify(req.url!.endsWith("/check") ? check : { slug: "Folder000001", title: "t", url: "/s/Folder000001", public: false, updated_at: 1 }));
      });
    });
    const { content } = await loadPublishable(dir);
    const { files } = content as { files: SiteFile[] };
    const sent = await new InstanceApi(url, TOKEN).publish(content, { title: "t" }).catch((e: unknown) => e);
    return { files, requests, manifest, sent };
  }

  test("asks once what is missing, sends only that, then the list, and waits when told to slow down", async () => {
    const { files, requests, manifest, sent } = await send({ missing_indexes: [1] });
    const twice = (line: string) => [line, line];
    expect(requests).toEqual([...twice("POST /api/shares/blobs/check"), ...twice(`PUT /api/shares/blobs/${files[1]!.sha256}`), ...twice("POST /api/shares")]);
    expect(manifest).toEqual({ kind: "site_cas", files: files.map((f) => [f.path, f.sha256, f.size]), title: "t" });
    expect(sent).toMatchObject({ slug: "Folder000001", visibility: "gated" });
  });

  test.each([{ missing: [] }, { missing_indexes: [2] }, { missing_indexes: [-1] }, { missing_indexes: ["0"] }])("sends nothing after an answer to the check that makes no sense: %j", async (check) => {
    const { requests, sent } = await send(check);
    expect([requests.length, (sent as CliError).code]).toEqual([2, "bad_response"]);
  });

  test.each([false, true])("text goes in gzip and a picture as it is; an Instance that cannot read gzip is asked once, then sent everything without (older: %s)", async (older) => {
    const text = "<p>text</p>".repeat(50), photo = randomBytes(2000);
    const dir = folder(`gzip-${older}`, { "index.html": text });
    writeFileSync(join(dir, "photo.png"), photo);
    const kept: [string, string][] = [];
    const { url, hits } = await standIn(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks), coding = req.headers["content-encoding"];
      if (req.url!.endsWith("/check")) return answerJson(res, 200, { missing_indexes: [0, 1] });
      if (older && coding) return answerJson(res, 400, { error: { code: "sha256_mismatch", message: "not these bytes" } });
      if (req.headers["content-type"] !== "application/gzip") kept.push([coding ?? "as it is", (coding ? gunzipSync(body) : body).toString("base64")]);
      answerJson(res, 201, { slug: "Folder000001", title: "t", url: "/s/Folder000001", public: false, updated_at: 1 });
    });
    const api = new InstanceApi(url, TOKEN);
    for (const path of [dir, join(dir, "index.html")]) {
      await expect(api.publish((await loadPublishable(path)).content, { title: "t" })).resolves.toMatchObject({ slug: "Folder000001" });
    }
    const page = [older ? "as it is" : "gzip", Buffer.from(text).toString("base64")];
    expect(kept.toSorted()).toEqual([page, page, ["as it is", photo.toString("base64")]].toSorted());
    expect(hits.length).toBe(older ? 6 : 5);
  });

  test("one that cannot read gzip and asks to slow down as well is waited for, and not for ever", async () => {
    const dir = folder("slow", { "index.html": "<p>text</p>".repeat(50) });
    /** How the publish ends when its body is answered with these, and then taken; and how often it was sent. */
    const answered = async (path: string, ...statuses: number[]) => {
      let sent = 0;
      const { url } = await standIn((req, res) => {
        req.resume();
        if (req.url!.endsWith("/check")) return answerJson(res, 200, { missing_indexes: [0] });
        res.setHeader("retry-after", "0");
        answerJson(res, req.url!.includes("/blobs/") || path !== dir ? statuses[sent++] ?? 201 : 201, { slug: "Folder000001", title: "t", url: "/s/Folder000001", public: false, updated_at: 1 });
      });
      const end = await new InstanceApi(url, TOKEN).publish((await loadPublishable(path)).content, { title: "t" }).then(() => "published", (e: CliError) => e.code);
      return [end, sent];
    };
    // Its refusal of gzip can take the last write of the minute.
    expect(await answered(join(dir, "index.html"), 400, 429)).toEqual(["published", 3]);
    expect(await answered(join(dir, "index.html"), 429)).toEqual(["rate_limited", 1]);
    expect(await answered(dir, 400, 429, 429, 429, 429)).toEqual(["published", 6]);
    expect(await answered(dir, 429, 429, 429, 429, 400, ...Array(20).fill(429))).toEqual(["rate_limited", 6]);
  });
});

describe("--expires", () => {
  const now = Date.UTC(2026, 9, 9, 12, 0, 0);
  test.each([
    ["never", null],
    ["30d", now + 30 * 86_400_000],
    ["12h", now + 12 * 3_600_000],
    ["2026-12-31", new Date(2027, 0, 1).getTime()],
    ["2026-12-31T18:00:00Z", Date.UTC(2026, 11, 31, 18)],
    ["2026-12-31T18:00:00-03:00", Date.UTC(2026, 11, 31, 21)],
  ])("%j", (raw, at) => {
    expect(parseExpires(raw, now)).toBe(at);
  });

  test.each(["", "0d", "-1d", "30", "30m", "1w", "tomorrow", "2026-13-40", "2026-02-31", "2026-02-30", "2026-04-31", "2026-11-31", "2026-12-31T18:00:00"])("%j is refused", (raw) => {
    expect(() => parseExpires(raw, now)).toThrow(CliError);
  });
});
