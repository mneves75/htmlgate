// A pattern that looks for an end that is not there, again from every place it could begin at, takes time with the square of
// its text. Three of htmlgate's did: on a config's blank lines, an email's blanks and a page's comments. So each pattern of
// the Worker and the CLI meets long repeats of its own pieces.
import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";

/** A regular expression where the code may have one: after an operator, an opening bracket, a comma or a return. */
const LITERAL = /(?:[(,=:[!&|?{;>]|\breturn)\s*\/(?![/*])((?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])+)\/([a-z]*)/g;

/** What a pattern is written with: its words, in order, and with them its signs and what a class or a blank may stand for. */
function pieces(source: string): { words: string[]; all: string[] } {
  const bare = source.replace(/\\\//g, "/").replace(/\\(?:[bBdDsSwW]|[pP]\{\w+\})|\(\?(?:[:=!]|<[=!]|<\w+>)|\{[\d,]+\}/g, "|");
  const parts = (text: string) => text.split(/[\\[\](){}|*+?.^$]+/).filter(Boolean);
  const words = parts(bare.replace(/\[(?:\\.|[^\]\\])*\]/g, "|"));
  const signs = [...parts(bare).join(""), ...[...source.matchAll(/\\(\W)/g)].map((m) => m[1]!)].filter((c) => /[^a-z0-9]/i.test(c));
  return { words, all: [...new Set([" ", "\n", "x", ...signs, ...words.flatMap((w) => (/^[a-z]/i.test(w) ? [w, ` ${w}`] : [w]))])] };
}

/** Texts that may cost a pattern more than their length: what comes once, what repeats, what comes last. */
function* texts(source: string): Generator<readonly [string, string, string]> {
  const { words, all } = pieces(source);
  for (const a of all) {
    for (const once of ["", "x"]) for (const last of ["", "\0", ...all.filter((p) => p.length === 1)]) yield [once, a, last];
    // With something between two pieces too: "<!-->" is a whole comment, and "<!--x>" is one that never ends.
    for (const b of all) for (const again of [a + b, `${a}x${b}`]) yield ["", again, "\0"];
    for (let i = 1; i <= Math.min(words.length, 8); i++) for (const by of ["", " "]) yield [words.slice(0, i).join(by), a, "\0"];
  }
}

/** The first text of 32 KiB that a pattern does not read in 2 ms. Those in proportion take 0.13 ms at most, and the lightest of the others takes 8. */
function slow(source: string, flags: string): string | null {
  const re = new RegExp(source, flags.replace("y", ""));
  const read = (text: string) => {
    re.lastIndex = 0;
    const began = performance.now();
    if (re.global) text.replace(re, "");
    else re.exec(text);
    return performance.now() - began;
  };
  for (const [once, again, last] of texts(source)) {
    const text = once + again.repeat(32_768 / again.length) + last;
    // A busy computer makes one try slower, not three, and none that much.
    for (let tries = 1, ms; (ms = read(text)) > 2; tries++) if (tries === 3 || ms > 50) return JSON.stringify([once, again, last]);
  }
  return null;
}

test.each([
  ["a config's blank lines", /^\s*api_url\s*=/m],
  ["an email's blanks", /^[ \t]+|[ \t]+$/g],
  ["a page's comments", /^(?:\s+|<!--[^]*?-->|<[!?][^>]*>|<(?:html|head)(?=[\s>])(?:[^>"']|"[^"]*"|'[^']*')*>)*/i],
  ["a page's handlers", /\son[a-z]+\s*=\s*(?<=<[a-z][^<>]*)("[^"]*"|'[^']*'|[^\s"'>]+)/gi],
  ["a page's base", /<base\b[^<>]*?\shref\s*=\s*["']?([^"'\s<>]*)[^<>]*>/i],
  ["a path's last part", /[^/]*$/],
])("a pattern that was slow on %s is found", (_what, { source, flags }) => {
  expect(slow(source, flags)).not.toBe(null);
});

test("every pattern of the Worker and the CLI takes time in proportion to its text", () => {
  const files = ["src", "packages/cli/src"].flatMap((dir) => readdirSync(dir, { recursive: true }).map((file) => `${dir}/${String(file)}`));
  const patterns = files.filter((file) => file.endsWith(".ts") && !file.includes("generated")).flatMap((file) =>
    [...readFileSync(file, "utf8").matchAll(LITERAL)].map((m) => ({ file, source: m[1]!, flags: m[2]! })));
  expect(patterns.length).toBeGreaterThan(80);
  const open = patterns.filter(({ source }) => /[*+]|\{\d+,\}/.test(source));
  expect(open.map((p) => ({ ...p, text: slow(p.source, p.flags) })).filter((p) => p.text)).toEqual([]);
});
