import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const CLI_INPUTS = ["LICENSE", "README.md", "package.json", "src", "tsconfig.json"];
export const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function temporaryBuild() {
  const scratch = join(ROOT, ".scratch");
  mkdirSync(scratch, { recursive: true });
  return mkdtempSync(join(scratch, "cli-archive-"));
}

export function tar(args, input) {
  const result = spawnSync("/usr/bin/tar", args, {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
    maxBuffer: 1024 * 1024,
    ...(input !== undefined ? { input } : {}),
  });
  if (result.error || result.status !== 0) throw new Error(`Source archive tar failed: ${result.error?.message || result.stderr?.toString()}`);
  return result.stdout;
}

/** A ustar archive with no owner, date or host metadata, so the same source gives the same bytes on every machine. */
function ustar(entries) {
  const parts = [];
  for (const { name, data } of entries) {
    const header = Buffer.alloc(512);
    const put = (at, value) => header.write(value, at, "latin1");
    const octal = (n, width) => n.toString(8).padStart(width, "0");
    put(0, data ? name : `${name}/`);
    put(100, data ? "000644 \0" : "000755 \0");
    for (const id of [108, 116, 329, 337]) put(id, "000000 \0");
    put(124, `${octal(data?.length ?? 0, 11)} 00000000000         ${data ? "0" : "5"}`);
    put(257, "ustar\x0000");
    put(148, `${octal(header.reduce((sum, byte) => sum + byte, 0), 6)}\0 `);
    parts.push(header);
    if (data) parts.push(data, Buffer.alloc(-data.length & 511));
  }
  const size = parts.reduce((sum, part) => sum + part.length, 0) + 1024;
  return Buffer.concat(parts, Math.ceil(size / 10240) * 10240);
}

export function buildArchive(cliRoot = join(ROOT, "packages/cli")) {
  if (!lstatSync(cliRoot).isDirectory()) throw new Error("Unsafe CLI source root.");
  const entries = [];
  const add = (name) => {
    if (!name.split("/").every((part) => /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(part)) || name.length > 99) throw new Error(`Unsafe source path: ${name}`);
    const input = join(cliRoot, name);
    const stat = lstatSync(input);
    if (stat.isSymbolicLink()) throw new Error(`Source symlink is forbidden: ${name}`);
    if (stat.isDirectory()) {
      if (name !== "src" && !name.startsWith("src/")) throw new Error(`Unapproved source directory: ${name}`);
      entries.push({ name });
      for (const child of readdirSync(input)) add(`${name}/${child}`);
    } else if (stat.isFile()) {
      if (name.startsWith("src/") && !name.endsWith(".ts")) throw new Error(`Unapproved source input: ${name}`);
      entries.push({ name, data: readFileSync(input) });
    } else {
      throw new Error(`Unsupported source type: ${name}`);
    }
  };
  for (const name of CLI_INPUTS) add(name);
  const config = JSON.parse(readFileSync(join(cliRoot, "tsconfig.json"), "utf8"));
  if (config.extends || JSON.stringify(config.include) !== '["src"]' || config.files || config.references) {
    throw new Error("CLI tsconfig must use only the approved standalone src inputs.");
  }
  return ustar(entries.sort((a, b) => (a.name < b.name ? -1 : 1)));
}

export function formulaMetadata(source) {
  const field = (name, pattern) => {
    const lines = source.match(new RegExp(`^  ${name}[^\\S\\r\\n]+.*$`, "gm")) || [];
    const declarations = (source.match(new RegExp(`^[ \\t]*${name}[ \\t]+.*$`, "gm")) || []).length;
    const expected = ["url", "sha256"].includes(name) ? (source.match(/^[ \t]*resource "[^"\n]+" do$/gm) || []).length + 1 : 1;
    if (lines.length !== 1 || declarations !== expected) throw new Error(`Formula ${name} must be found exactly once.`);
    const match = lines[0].match(pattern);
    if (!match) throw new Error(`Malformed formula ${name}.`);
    return match[1];
  };
  const sha256 = field("sha256", /^  sha256 "([a-f0-9]{64})"$/);
  const archive = field("url", /^  url "file:\/\/#\{Pathname\(__FILE__\)\.realpath\.dirname\}\/sources\/([a-f0-9]{64}\.tar)"$/);
  const version = field("version", /^  version "([^"\r\n]+)"$/);
  const revision = field("revision", /^  revision (1)$/);
  if (archive !== `${sha256}.tar`) throw new Error("Formula archive filename does not match sha256.");
  return { sha256, archive, version, revision: Number(revision) };
}

export function verifyArchive(root, source = readFileSync(join(root, "Formula/htmlgate.rb"), "utf8")) {
  const metadata = formulaMetadata(source);
  const archive = readFileSync(join(root, "Formula/sources", metadata.archive));
  if (digest(archive) !== metadata.sha256) throw new Error("Source archive SHA-256 mismatch.");
  if (!archive.equals(buildArchive(join(root, "packages/cli")))) throw new Error("Source archive is stale: approved CLI inputs differ.");
  return { ...metadata, bytes: archive };
}
