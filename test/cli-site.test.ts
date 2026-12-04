// The CLI's side of sites and expiry, without an Instance: what `publish` reads from a folder or a .zip, and how
// `--expires` is read. The zip it makes is read back by the Instance's own reader (src/zip.ts).
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { CliError } from "../packages/cli/src/errors";
import { loadPublishable, parseExpires } from "../packages/cli/src/files";
import { writeZip } from "../packages/cli/src/zip";
import { readSite } from "../src/zip";

const root = mkdtempSync(join(tmpdir(), "htmlgate-cli-site-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function folder(name: string, files: Record<string, string>): string {
  const dir = join(root, name);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

async function refusal(path: string): Promise<CliError> {
  const e = await loadPublishable(path).then(() => null, (x: unknown) => x);
  expect(e).toBeInstanceOf(CliError);
  return e as CliError;
}

describe("publishing a folder", () => {
  test("zips its files, leaving out dotfiles and __MACOSX, and accepts a trailing slash on the folder path", async () => {
    const dir = folder("site", {
      "index.html": "<!doctype html><title>t</title>", "css/a.css": "p{}", "css-reset.css": "body{}", ".fixture-note": "local note", ".env": "SECRET=1", ".git/config": "x", "img/.DS_Store": "x", "__MACOSX/._index.html": "junk",
    });
    const { content } = await loadPublishable(dir + "/");
    expect(content.kind).toBe("site");
    const site = await readSite((content as { zip: Uint8Array }).zip);
    expect(site.map((e) => e.path)).toEqual(["css/a.css", "css-reset.css", "index.html"]);
  });

  test("applies one scan budget across folders, including ignored and empty entries", async () => {
    const dir = folder("scan-limit", { "index.html": "x", "assets/a.txt": "a" });
    for (let n = 0; n < 4093; n++) mkdirSync(join(dir, "assets", ".entry-" + n));
    expect((await loadPublishable(dir)).content.kind).toBe("site");
    mkdirSync(join(dir, "empty"));
    expect((await refusal(dir)).code).toBe("file_too_large");
  });

  test("applies the 512-byte relative path limit to empty directories", async () => {
    const dir = folder("path-limit", { "index.html": "x" });
    const prefix = join("a".repeat(200), "b".repeat(200));
    mkdirSync(join(dir, prefix, "é".repeat(55)), { recursive: true });
    expect((await loadPublishable(dir)).content.kind).toBe("site");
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
    const e = await refusal(folder("noindex", { "page.html": "x" }));
    expect(e.code).toBe("site_invalid");
  });

  test("sends a .zip as it is, and a page as HTML", async () => {
    const zip = writeZip([{ path: "index.html", data: new TextEncoder().encode("x") }]);
    writeFileSync(join(root, "ready.zip"), zip);
    const z = await loadPublishable(join(root, "ready.zip"));
    expect(z.content).toEqual({ kind: "site", zip: new Uint8Array(zip) });
    writeFileSync(join(root, "page.html"), "<p>hi</p>");
    expect((await loadPublishable(join(root, "page.html"))).content).toEqual({ kind: "page", html: "<p>hi</p>" });
  });
});

describe("--expires", () => {
  const now = Date.UTC(2026, 9, 9, 12, 0, 0);
  test.each([
    ["never", null],
    ["30d", now + 30 * 86_400_000],
    ["12h", now + 12 * 3_600_000],
    ["2026-12-31", Date.UTC(2026, 11, 31)],
    ["2026-12-31T18:00:00Z", Date.UTC(2026, 11, 31, 18)],
    ["2026-12-31T18:00:00-03:00", Date.UTC(2026, 11, 31, 21)],
  ])("%j", (raw, at) => {
    expect(parseExpires(raw, now)).toBe(at);
  });

  test.each(["", "0d", "-1d", "30", "30m", "1w", "tomorrow", "2026-13-40", "2026-02-31", "2026-02-30", "2026-04-31", "2026-11-31", "2026-12-31T18:00:00"])("%j is refused", (raw) => {
    expect(() => parseExpires(raw, now)).toThrow(CliError);
  });
});
