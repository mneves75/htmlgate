import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, opendir, readlink, type FileHandle } from "node:fs/promises";
import { basename, join, parse, posix, resolve, sep } from "node:path";
import { unescape } from "node:querystring";
import { CliError } from "./errors.ts";

export interface SiteFile {
  path: string;
  fullPath: string;
  shownPath: string;
  sha256: string;
  size: number;
}

export type Content =
  | { kind: "page"; html: string }
  | { kind: "site"; zip: Uint8Array }
  | { kind: "site_cas"; files: SiteFile[] };

const LIMITS = { htmlBytes: 2 * 1024 * 1024, zipBytes: 10 * 1024 * 1024, files: 1000, fileBytes: 5 * 1024 * 1024, totalBytes: 25 * 1024 * 1024, pathBytes: 512, folderEntries: 4096 };
const MAX_KEYS = 10;
const MAX_WARNINGS = 5;
const DAY_MS = 24 * 60 * 60 * 1000;
const DEC = new TextDecoder();

// macOS sys/fcntl.h (11+): fail open if any path component is a symlink; not exported by Node.
const O_NOFOLLOW_ANY = 0x20000000;

async function openReal(path: string): Promise<FileHandle> {
  const linked = () => new CliError("unsafe_path", `${path} goes through a symbolic link. The CLI publishes only a real file, named by its real path.`, {
    hint: "Pass the file's real path (see `realpath`), or check who else can write to its directory.",
  });
  // O_NONBLOCK prevents opening a FIFO from blocking before fstat.
  const flags = constants.O_RDONLY | constants.O_NONBLOCK;
  if (process.platform === "darwin") {
    // macOS /tmp, /var, and /etc are symlinks into /private.
    const real = path.replace(/^\/(tmp|var|etc)(?=\/|$)/, "/private/$1");
    return open(real, flags | O_NOFOLLOW_ANY).catch((e: NodeJS.ErrnoException) => {
      throw e.code === "ELOOP" ? linked() : e;
    });
  }
  if (process.platform !== "linux") {
    // Other platforms lack O_NOFOLLOW_ANY and /proc/self/fd; component lstat before open is best-effort against concurrent writes.
    const { root } = parse(path);
    let at = root;
    for (const part of path.slice(root.length).split(sep).filter(Boolean)) {
      at = join(at, part);
      if ((await lstat(at)).isSymbolicLink()) throw linked();
    }
  }
  const fh = await open(path, flags | constants.O_NOFOLLOW).catch((e: NodeJS.ErrnoException) => {
    throw e.code === "ELOOP" ? linked() : e;
  });
  // Linux has no O_NOFOLLOW_ANY: confirm the opened descriptor's resolved path matches what was requested.
  if (process.platform === "linux") {
    let resolved: string;
    try {
      resolved = await readlink(`/proc/self/fd/${fh.fd}`);
    } catch (e) {
      await fh.close();
      throw e;
    }
    if (resolved !== path) {
      await fh.close();
      throw linked();
    }
  }
  return fh;
}

const notAFile = (shown: string) => new CliError("file_not_found", `No such file: ${shown}`, { hint: "Pass an HTML file, a .zip or a folder with an index.html." });
const tooLarge = (message: string) => new CliError("file_too_large", message, { hint: "Compress or leave out large media, or publish fewer files." });

async function openShown(path: string, shown: string): Promise<FileHandle> {
  return openReal(path).catch((e: unknown) => {
    if (e instanceof CliError) throw e;
    const { code } = e as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR") throw notAFile(shown);
    throw new CliError("file_unreadable", `Cannot read ${shown}: ${code === "EACCES" || code === "EPERM" ? "permission denied" : (code ?? "unknown error")}.`, { hint: "Check the file's permissions." });
  });
}

const SCAN_CONCURRENCY = 8;

/** Reads a real file into a single pre-sized buffer (no intermediate chunk copies), handling growth up to `cap`. */
async function readAll(path: string, shown: string, cap: number): Promise<Buffer> {
  const fh = await openShown(path, shown);
  try {
    const st = await fh.stat();
    if (!st.isFile()) throw notAFile(shown);
    const over = (size: number | string) => tooLarge(`${shown} is ${size} bytes; the most is ${cap}.`);
    if (st.size > cap) throw over(st.size);
    const initial = Math.min(Math.max(st.size + 1, 1), cap + 1);
    const buf = Buffer.allocUnsafe(initial);
    let n = 0;
    while (n < buf.length) {
      const { bytesRead } = await fh.read(buf, n, buf.length - n, n);
      if (bytesRead === 0) return buf.subarray(0, n);
      n += bytesRead;
      if (n > cap) throw over(`more than ${cap}`);
    }
    // File grew after stat(): stream any remaining bytes up to cap + 1.
    const extra: Buffer[] = [buf];
    for (;;) {
      const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, cap + 1 - n));
      const { bytesRead } = await fh.read(chunk, 0, chunk.length, n);
      if (bytesRead === 0) return Buffer.concat(extra, n);
      n += bytesRead;
      if (n > cap) throw over(`more than ${cap}`);
      extra.push(chunk.subarray(0, bytesRead));
    }
  } finally {
    await fh.close();
  }
}

/** What to publish. `warnings` is what in it cannot work in a Share; `scripted`, whether it may have scripts, which nothing here runs. */
export interface Loaded { path: string; content: Content; warnings: string[]; scripted: boolean }

export async function loadPublishable(file: string): Promise<Loaded> {
  const path = resolve(file);
  const fh = await openShown(path, file);
  if ((await fh.stat().finally(() => fh.close())).isDirectory()) {
    const { files, ...found } = await scanFolder(path, file);
    return { path, content: { kind: "site_cas", files }, ...found };
  }
  if (/\.zip$/i.test(path)) return { path, content: { kind: "site", zip: new Uint8Array(await readAll(path, file, LIMITS.zipBytes)) }, warnings: [], scripted: true };
  const bytes = await readAll(path, file, LIMITS.htmlBytes);
  let html: string;
  try {
    html = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch (cause) {
    throw new CliError("invalid_arg", `${file} is not UTF-8 text.`, { hint: "Save it as UTF-8, so that no letter is lost.", cause });
  }
  const name = basename(path);
  const asked = needs("html", html);
  return { path, content: { kind: "page", html }, warnings: warningsFor([name], [[name, asked]], "Publish its folder instead of the page alone."), scripted: asked.scripted };
}

/** Lists a folder's files with their digests, hashing files with bounded concurrency while keeping deterministic order. */
async function scanFolder(root: string, shown: string): Promise<{ files: SiteFile[]; warnings: string[]; scripted: boolean }> {
  const pending: { path: string; fullPath: string; shownPath: string; type: string | undefined }[] = [];
  let visited = 0;
  async function sortedEntries(dir: string) {
    const entries = [];
    for await (const entry of await opendir(dir)) {
      if (++visited > LIMITS.folderEntries) throw tooLarge(`${shown} has more than ${LIMITS.folderEntries} folder entries.`);
      if (entry.name.startsWith(".") || (dir === root && entry.name === "__MACOSX")) continue;
      entries.push(entry);
    }
    return entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }
  async function walk(dir: string, prefix: string): Promise<void> {
    for (const e of await sortedEntries(dir)) {
      const path = prefix + e.name;
      const shownPath = join(shown, path);
      if (e.isSymbolicLink()) {
        throw new CliError("unsafe_path", `${shownPath} is a symbolic link. A site is published from real files only.`, { hint: "Copy the file into the folder, or remove the link." });
      }
      if (Buffer.byteLength(path) > LIMITS.pathBytes) throw new CliError("site_invalid", `${shownPath} is too long: a path is at most ${LIMITS.pathBytes} bytes.`);
      if (e.isDirectory()) {
        await walk(join(dir, e.name), path + "/");
        continue;
      }
      if (!e.isFile()) throw new CliError("unsafe_path", `${shownPath} is not a regular file.`);
      if (pending.length === LIMITS.files) throw tooLarge(`${shown} has more than ${LIMITS.files} files; a site has at most that.`);
      pending.push({ path, fullPath: join(dir, e.name), shownPath, type: /\.(html?|css|m?js)$/i.exec(path)?.[1]?.toLowerCase() });
    }
  }
  await walk(root, "");
  if (!pending.some((f) => f.path === "index.html")) {
    throw new CliError("site_invalid", `${shown} has no index.html at its top.`, { hint: "A site opens at its index.html." });
  }
  const files = Array.from<SiteFile>({ length: pending.length });
  const inspected = Array.from<[string, Needs] | undefined>({ length: pending.length });
  let total = 0, next = 0, firstError: unknown;
  const workers = Math.min(SCAN_CONCURRENCY, pending.length);
  await Promise.all(Array.from({ length: workers }, async () => {
    while (firstError === undefined && next < pending.length) {
      const index = next++;
      const entry = pending[index]!;
      try {
        const data = await readAll(entry.fullPath, entry.shownPath, LIMITS.fileBytes);
        total += data.byteLength;
        if (total > LIMITS.totalBytes) throw tooLarge(`${shown} holds more than ${LIMITS.totalBytes} bytes; a site holds at most that.`);
        files[index] = {
          path: entry.path, fullPath: entry.fullPath, shownPath: entry.shownPath,
          sha256: createHash("sha256").update(data).digest("hex"), size: data.byteLength,
        };
        if (entry.type) inspected[index] = [entry.path, needs(entry.type, DEC.decode(data))];
      } catch (err) {
        firstError ??= err;
      }
    }
  }));
  if (firstError !== undefined) throw firstError;
  const needed = inspected.filter((x): x is [string, Needs] => x !== undefined);
  return { files, warnings: warningsFor(files.map((f) => f.path), needed), scripted: needed.some(([, { scripted }]) => scripted) };
}

interface Needs { base: string; links: string[]; storage: string | undefined; scripted: boolean }

/** What a page does not ask for by itself: what is in a comment, and what a script may write. */
const UNREAD = /<!--[\s\S]*?(?:-->|$)|(<script\b[^<>]*>)([\s\S]*?)(?:<\/script|$)/gi;
/** A script element that no browser runs. */
const DATA = /\stype\s*=\s*["']?(?:[\w.+/-]*json|importmap|speculationrules)\b/i;
/** A tag as far as its end. What is quoted in it may hold a ">", or be a whole picture. */
const TAG = /<[a-z](?:[^<>"']+|"[^"]*"|'[^']*')*/gi;
const ATTRIBUTE = /\s([^\s"'<>/=]+)\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+)/g;
const BASE = /<base\b[^<>]*?\shref\s*=\s*["']?([^"'\s<>]*)/i;
const LINK = /(?<=[\s"'/])(?:src|href|poster)\s*=\s*(?:"([^"{]+)"|'([^'{]+)'|([^\s"'>{]+))|\burl\(\s*["']?([^"')\s]+)/gi;
const STORAGE = /\b(?:localStorage|sessionStorage|indexedDB)\b|\bdocument\.cookie\b/;

/** What a page, a style or a script asks for: other files, from where its addresses start, and the browser's storage. */
function needs(type: string, text: string): Needs {
  let scripts = type.endsWith("js") ? text : "";
  const markup = scripts ? "" : text.replace(UNREAD, (_, tag = "", script = "") => {
    if (tag && !DATA.test(tag)) scripts += script + "\n";
    return tag;
  });
  for (const [tag] of markup.matchAll(TAG)) {
    for (const [, name, value] of tag.matchAll(ATTRIBUTE)) if (/^on[a-z]/i.test(name!)) scripts += value + "\n";
  }
  const base = BASE.exec(markup);
  const links = [...markup.replace(base?.[0] ?? "", "").matchAll(LINK)].map((m) => (m[1] ?? m[2] ?? m[3] ?? m[4])!);
  return { base: base?.[1] ?? "", links: [...new Set(links)], storage: STORAGE.exec(scripts)?.[0], scripted: scripts !== "" };
}

/** Where the files are taken to be, so that an address that climbs out of the Share is seen to. */
const TOP = "/~/";

/** A Share is served under a path of its own in a sandbox, so an address from the top of the host and the browser's storage are out of its reach. */
function warningsFor(paths: string[], needed: [string, Needs][], instead = ""): string[] {
  // The Instance reads both spellings of an accented letter as one.
  const there = new Set(paths.map((path) => path.normalize("NFC")));
  const out: string[] = [];
  for (const [page, { base, links, storage }] of needed) {
    const from = URL.parse(base, `http://share${TOP}${page.split("/").map(encodeURIComponent).join("/")}`);
    const lost = from?.host === "share" && !from.pathname.startsWith(TOP);
    const folder = unescape(from?.pathname.slice(TOP.length) ?? "").replace(/(?<![^/])[^/]*$/, "");
    if (lost) out.push(`${page} sets its base to ${base}, which is outside the Share: none of its relative addresses work.`);
    for (const link of lost ? [] : links) {
      const url = URL.parse(link, from?.href);
      if (url?.host !== "share") continue;
      const inside = url.pathname.startsWith(TOP);
      const wanted = unescape(url.pathname.slice(inside ? TOP.length : 1)).replace(/(^|\/)$/, "$1index.html").normalize("NFC");
      if (!inside) out.push(`${page} refers to ${link}, which is outside the Share.${there.has(wanted) ? ` Use ${posix.relative(folder, wanted)}.` : ""}`);
      else if (!there.has(wanted)) out.push(`${page} refers to ${link}, which is not in the Share. ${instead}`.trimEnd());
    }
    if (storage) out.push(`${page} uses ${storage}. A Share has no storage or cookies: the script stops there unless it catches the error.`);
  }
  return out.length > MAX_WARNINGS ? [...out.slice(0, MAX_WARNINGS), `And ${out.length - MAX_WARNINGS} more like these.`] : out;
}

/** Reads a scanned file again for its upload, and refuses it if it is no longer the one that was scanned. */
export async function readUnchanged(file: SiteFile): Promise<Uint8Array> {
  const data = await readAll(file.fullPath, file.shownPath, LIMITS.fileBytes);
  if (createHash("sha256").update(data).digest("hex") !== file.sha256) {
    throw new CliError("file_changed", `${file.shownPath} changed while publishing. Run publish again.`);
  }
  return new Uint8Array(data);
}

/** The moment a Share closes. A date alone includes that day, where this machine is. */
export function parseExpires(raw: string, now: number): number | null {
  const s = raw.trim();
  if (s === "never") return null;
  const rel = /^([1-9][0-9]{0,4})([dh])$/.exec(s);
  if (rel) return now + Number(rel[1]) * (rel[2] === "d" ? DAY_MS : DAY_MS / 24);
  try {
    return /^\d{4}-\d\d-\d\d$/.test(s)
      ? Temporal.PlainDate.from(s).add({ days: 1 }).toZonedDateTime(Temporal.Now.timeZoneId()).epochMilliseconds
      : Temporal.Instant.from(s).epochMilliseconds;
  } catch {
    throw new CliError("invalid_arg", `--expires "${raw}" is not a time.`, { hint: "Use never, 30d, 12h, YYYY-MM-DD (through that day) or YYYY-MM-DDT18:00:00Z." });
  }
}

export function parseMetadata(pairs: string[]): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  for (const pair of pairs) {
    const eq = pair.indexOf("=");
    if (eq < 0) throw new CliError("invalid_arg", `The tag --metadata "${pair}" must be in key=value form.`);
    if (eq === 0) throw new CliError("invalid_arg", `The tag --metadata "${pair}" has an empty key.`);
    out[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
  if (Object.keys(out).length > MAX_KEYS) throw new CliError("invalid_arg", `A Share has at most ${MAX_KEYS} tags.`);
  return out;
}
