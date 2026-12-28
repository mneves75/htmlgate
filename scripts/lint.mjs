#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import ts from "typescript-classic";
import { checkVersionSync } from "./sync-version.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function walk(dir, extRe = /\.(?:tsx?|mjs)$/) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full, extRe));
    else if (extRe.test(entry.name) && !entry.name.endsWith(".d.ts")) out.push(full);
  }
  return out.sort();
}

function lineOf(sf, pos) {
  return sf.getLineAndCharacterOfPosition(pos).line + 1;
}

function stringLiteral(node) {
  if (!node) return null;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  return null;
}

function objectProperty(obj, name) {
  if (!obj || !ts.isObjectLiteralExpression(obj)) return undefined;
  for (const prop of obj.properties) {
    if (ts.isPropertyAssignment(prop)) {
      const key = ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) ? prop.name.text : undefined;
      if (key === name) return prop.initializer;
    } else if (ts.isShorthandPropertyAssignment(prop) && prop.name.text === name) {
      return prop.name;
    }
  }
  return undefined;
}

function isInsideFunction(node, name) {
  let cur = node.parent;
  while (cur) {
    if ((ts.isFunctionDeclaration(cur) || ts.isFunctionExpression(cur) || ts.isMethodDeclaration(cur)) && cur.name && ts.isIdentifier(cur.name) && cur.name.text === name) {
      return true;
    }
    cur = cur.parent;
  }
  return false;
}

function hasObjectSpread(obj) {
  return ts.isObjectLiteralExpression(obj) && obj.properties.some((p) => ts.isSpreadAssignment(p));
}

function isInsideCssVariable(node) {
  let cur = node.parent;
  while (cur) {
    if (ts.isVariableDeclaration(cur) && ts.isIdentifier(cur.name) && cur.name.text.endsWith("_CSS")) return true;
    cur = cur.parent;
  }
  return false;
}

function isAsciiCharLowercaseCall(callNode, sf) {
  if (!ts.isPropertyAccessExpression(callNode.expression) || callNode.expression.name.text !== "toLowerCase") return false;
  if (!ts.isIdentifier(callNode.expression.expression)) return false;
  const recvName = callNode.expression.expression.text;
  const fn = callNode.parent;
  if (!fn || !ts.isArrowFunction(fn) || fn.body !== callNode) return false;
  if (fn.parameters.length !== 1 || !ts.isIdentifier(fn.parameters[0].name) || fn.parameters[0].name.text !== recvName) return false;
  const parentCall = fn.parent;
  return Boolean(
    parentCall && ts.isCallExpression(parentCall)
    && ts.isPropertyAccessExpression(parentCall.expression)
    && parentCall.expression.name.text === "replace"
    && parentCall.arguments.length >= 2
    && parentCall.arguments[1] === fn
    && parentCall.arguments[0].getText(sf) === "/[A-Z]/g",
  );
}

function stripCssCommentsLinear(css) {
  let out = "";
  let i = 0;
  const n = css.length;
  while (i < n) {
    const ch = css.charCodeAt(i);
    if (ch === 34 || ch === 39) { // " or '
      const quote = ch;
      out += css[i++];
      while (i < n) {
        const c = css.charCodeAt(i);
        out += css[i++];
        if (c === 92 && i < n) { // backslash escape inside string
          out += css[i++];
        } else if (c === quote) {
          break;
        }
      }
    } else if (ch === 47 && i + 1 < n && css.charCodeAt(i + 1) === 42) { // /*
      out += "  ";
      i += 2;
      while (i < n) {
        if (css.charCodeAt(i) === 42 && i + 1 < n && css.charCodeAt(i + 1) === 47) {
          out += "  ";
          i += 2;
          break;
        }
        out += css.charCodeAt(i) === 10 ? "\n" : " ";
        i++;
      }
    } else {
      out += css[i++];
    }
  }
  return out;
}

function decodeCssEscapes(css) {
  // CSS Syntax 3: backslash + newline is a line continuation inside strings/tokens; hex escapes consume optional trailing whitespace.
  return css
    .replace(/\\\r?\n/g, "")
    .replace(/\\([0-9a-fA-F]{1,6})(?:\r\n|[ \t\r\n\f])?|\\([^\r\n])/g, (_m, hex, ch) => {
      if (hex) {
        const cp = parseInt(hex, 16);
        return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
      }
      return ch ?? "";
    });
}

function scriptKindFor(relPath) {
  if (relPath.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (relPath.endsWith(".ts")) return ts.ScriptKind.TS;
  return ts.ScriptKind.JS;
}

export function lintCss(relPath, content) {
  const findings = [];
  const report = (rule, line, message) => findings.push({ rule, file: relPath, line, message });
  const decoded = decodeCssEscapes(stripCssCommentsLinear(content));
  const lines = decoded.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (/\burl\s*\(|@font-face\b|@import\b/i.test(lines[i])) {
      report("no-css-url-or-font-face", i + 1, "Do not use url(), @font-face, or @import in stylesheets. Use system fonts and CSS gradients only.");
    }
  }
  return findings;
}

function extractRootTokens(cssText) {
  const match = /:root\s*\{([^}]+)\}/.exec(cssText);
  if (!match) return null;
  const tokens = Object.create(null);
  const normalize = (val) => val
    .replace(/\s+/g, " ")
    .replace(/\s*,\s*/g, ",")
    .replace(/\b0+(\.\d+)/g, "$1")
    .trim();
  for (const part of match[1].split(";")) {
    const colon = part.indexOf(":");
    if (colon === -1) continue;
    const key = part.slice(0, colon).trim();
    if (!key.startsWith("--")) continue;
    tokens[key] = normalize(part.slice(colon + 1));
  }
  return tokens;
}

export const SHARED_DESIGN_TOKENS = [
  "--ground", "--sunken", "--ink", "--muted", "--rule",
  "--board", "--board-edge", "--board-ink", "--board-dim", "--board-rule",
  "--cell", "--hinge", "--signal", "--signal-hover", "--signal-ink",
  "--public", "--radius", "--sans", "--mono",
];

export function checkDesignTokenSync(root = ROOT) {
  const findings = [];
  const pagesPath = join(root, "src/pages.ts");
  const siteCssPath = join(root, "site/public/style.css");
  const pagesSrc = readFileSync(pagesPath, "utf8");
  const baseCssMatch = /const BASE_CSS = `([\s\S]*?)`;/.exec(pagesSrc);
  const instanceTokens = baseCssMatch ? extractRootTokens(baseCssMatch[1]) : null;
  const siteTokens = extractRootTokens(readFileSync(siteCssPath, "utf8"));
  if (!instanceTokens) {
    findings.push({ rule: "design-tokens-in-sync", file: "src/pages.ts", line: 1, message: "Could not parse :root design tokens in BASE_CSS." });
    return findings;
  }
  if (!siteTokens) {
    findings.push({ rule: "design-tokens-in-sync", file: "site/public/style.css", line: 1, message: "Could not parse :root design tokens in site/public/style.css." });
    return findings;
  }
  for (const token of SHARED_DESIGN_TOKENS) {
    if (instanceTokens[token] !== siteTokens[token]) {
      findings.push({
        rule: "design-tokens-in-sync",
        file: "site/public/style.css",
        line: 1,
        message: `Shared design token ${token} differs between src/pages.ts (${instanceTokens[token] ?? "missing"}) and site/public/style.css (${siteTokens[token] ?? "missing"}). Change both together.`,
      });
    }
  }
  if (instanceTokens["--focus-ground"] !== siteTokens["--focus"]) {
    findings.push({
      rule: "design-tokens-in-sync",
      file: "site/public/style.css",
      line: 1,
      message: `Focus token differs between src/pages.ts --focus-ground (${instanceTokens["--focus-ground"] ?? "missing"}) and site/public/style.css --focus (${siteTokens["--focus"] ?? "missing"}).`,
    });
  }
  if (siteTokens["--accent"] !== "var(--signal)") {
    findings.push({
      rule: "design-tokens-in-sync",
      file: "site/public/style.css",
      line: 1,
      message: `Landing --accent must alias var(--signal) (got ${siteTokens["--accent"] ?? "missing"}).`,
    });
  }
  return findings;
}

/**
 * Owner decision D1 (plans/023-landing-redesign.md): the five landing files stay inside these raw and
 * gzip ceilings. The gzip figure is this repository's own measure, taken with zlib at level 9 so it is
 * reproducible and is the tightest common level; the edge serves a smaller brotli body.
 */
export const LANDING_BYTE_CEILINGS = [
  { file: "site/public/index.html", raw: 18000, gzip: 6000 },
  { file: "site/public/en/index.html", raw: 18000, gzip: 6000 },
  { file: "site/public/privacidade/index.html", raw: 18000, gzip: 6000 },
  { file: "site/public/en/privacy/index.html", raw: 18000, gzip: 6000 },
  { file: "site/public/style.css", raw: 20000, gzip: 6000 },
];

export function checkLandingBytes(root = ROOT) {
  const findings = [];
  for (const { file, raw, gzip } of LANDING_BYTE_CEILINGS) {
    if (!existsSync(join(root, file))) {
      findings.push({ rule: "landing-byte-ceiling", file, line: 1, message: `Landing file "${file}" is missing; the byte ceiling cannot be checked and the route it serves would 404.` });
      continue;
    }
    const bytes = readFileSync(join(root, file));
    const packed = gzipSync(bytes, { level: 9 }).length;
    if (bytes.length > raw) {
      findings.push({ rule: "landing-byte-ceiling", file, line: 1, message: `${file} is ${bytes.length} B raw, over the ${raw} B ceiling (owner decision D1). Trim copy or move bytes out of the landing.` });
    }
    if (packed > gzip) {
      findings.push({ rule: "landing-byte-ceiling", file, line: 1, message: `${file} is ${packed} B gzipped at level 9, over the ${gzip} B ceiling (owner decision D1). Trim copy or move bytes out of the landing.` });
    }
  }
  return findings;
}

export function checkCiAndHygiene(root = ROOT) {
  const findings = [];
  const nvmrc = readFileSync(join(root, ".nvmrc"), "utf8").trim();
  const majorMatch = /^(\d+)\./.exec(nvmrc);
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const expectedEngine = majorMatch ? `>=${majorMatch[1]}.0.0 <${Number(majorMatch[1]) + 1}.0.0` : "";
  if (!majorMatch || pkg.engines?.node !== expectedEngine) {
    findings.push({
      rule: "ci-and-hygiene-invariants",
      file: "package.json",
      line: 1,
      message: `package.json engines.node (${pkg.engines?.node ?? "missing"}) must match .nvmrc major (${nvmrc} -> "${expectedEngine}").`,
    });
  }
  const workflow = readFileSync(join(root, ".github/workflows/release-validation.yml"), "utf8");
  const jobsSectionIdx = workflow.indexOf("\njobs:\n");
  const jobsSection = jobsSectionIdx >= 0 ? workflow.slice(jobsSectionIdx + 7) : workflow;
  const jobBlocks = jobsSection.split(/\n(?=  [a-zA-Z0-9_-]+:\n)/).filter((b) => /^  [a-zA-Z0-9_-]+:/m.test(b));
  const pinnedPnpm = typeof pkg.packageManager === "string" && pkg.packageManager.startsWith("pnpm@") ? pkg.packageManager : null;
  let setupNodeJobCount = 0;
  for (const jobBlock of jobBlocks) {
    const jobName = /^  ([a-zA-Z0-9_-]+):/.exec(jobBlock)?.[1] ?? "unknown";
    const setupNodes = jobBlock.split(/^      - /m).filter((step) => /^uses: actions\/setup-node@/m.test(step));
    if (setupNodes.length === 0) continue;
    setupNodeJobCount++;
    for (const step of setupNodes) {
      if (!/^          node-version-file: \.nvmrc$/m.test(step)) {
        findings.push({ rule: "ci-and-hygiene-invariants", file: ".github/workflows/release-validation.yml", line: 1, message: `Job "${jobName}" actions/setup-node step must use \`node-version-file: .nvmrc\`.` });
      }
    }
    if (pinnedPnpm) {
      const nonCommentLines = jobBlock
        .split(/\r?\n/)
        .map((line) => line.replace(/(?:^|[ \t])#.*$/, ""));
      const pnpmInstalls = [];
      for (const line of nonCommentLines) {
        if (/^\s*npm\s+install\b/.test(line)) {
          for (const m of line.matchAll(/(?:^|\s)(pnpm@[^\s'"`;|&]+)/g)) pnpmInstalls.push(m[1]);
        }
      }
      const anyPnpmPin = nonCommentLines.flatMap((line) => [...line.matchAll(/\bpnpm@[^\s'"`;|&]+/g)].map((m) => m[0]));
      if (pnpmInstalls.length === 0 || anyPnpmPin.some((p) => p !== pinnedPnpm)) {
        findings.push({
          rule: "ci-and-hygiene-invariants",
          file: ".github/workflows/release-validation.yml",
          line: 1,
          message: `Job "${jobName}" pnpm install pin (${pnpmInstalls.join(", ") || "none"}) must match package.json packageManager (${pinnedPnpm}).`,
        });
      }
    }
  }
  if (setupNodeJobCount === 0) {
    findings.push({ rule: "ci-and-hygiene-invariants", file: ".github/workflows/release-validation.yml", line: 1, message: "Release validation workflow must configure actions/setup-node." });
  }
  const gitignoreRaw = readFileSync(join(root, ".gitignore"), "utf8").split(/\r?\n/).map((l) => l.trim());
  const gitignoreLines = new Set(gitignoreRaw);
  const requiredIgnores = [
    { pattern: ".scratch/", samples: [".scratch/probe.txt", "nested/.scratch/probe.txt"] },
    { pattern: ".instance/", samples: [".instance/production.json", "nested/.instance/production.json"] },
    { pattern: "docs/handoffs/", samples: ["docs/handoffs/probe.md"] },
    { pattern: "instance.json", samples: ["instance.json", "nested/instance.json"] },
    { pattern: "credentials.json", samples: ["credentials.json", "nested/credentials.json"] },
    { pattern: ".dev.vars*", samples: [".dev.vars", "nested/.dev.vars.local"] },
    { pattern: ".env*", samples: [".env", "nested/.env.local"] },
  ];
  for (const { pattern } of requiredIgnores) {
    if (!gitignoreLines.has(pattern)) {
      findings.push({
        rule: "ci-and-hygiene-invariants",
        file: ".gitignore",
        line: 1,
        message: `.gitignore must keep "${pattern}" ignored so account/local data never ships in this public repository.`,
      });
    }
    const bare = pattern.replace(/\/$/, "").replace(/\*$/, "");
    if (gitignoreRaw.some((l) => l.startsWith("!") && l.slice(1).includes(bare))) {
      findings.push({
        rule: "ci-and-hygiene-invariants",
        file: ".gitignore",
        line: 1,
        message: `.gitignore must not negate required secret/local exclusion "${pattern}".`,
      });
    }
  }
  if (existsSync(join(root, ".git"))) {
    const allSamples = requiredIgnores.flatMap((r) => r.samples);
    const checkIgnore = spawnSync("git", ["check-ignore", "--no-index", ...allSamples], { cwd: root, encoding: "utf8" });
    if (checkIgnore.error || (checkIgnore.status !== 0 && checkIgnore.status !== 1)) {
      findings.push({
        rule: "ci-and-hygiene-invariants",
        file: ".gitignore",
        line: 1,
        message: `git check-ignore failed (status=${checkIgnore.status ?? "err"}): ${checkIgnore.error?.message || checkIgnore.stderr?.trim() || "unknown error"}.`,
      });
    } else {
      const ignoredSet = new Set(checkIgnore.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean));
      for (const { pattern, samples } of requiredIgnores) {
        for (const sample of samples) {
          if (!ignoredSet.has(sample)) {
            findings.push({
              rule: "ci-and-hygiene-invariants",
              file: ".gitignore",
              line: 1,
              message: `git check-ignore --no-index does not ignore "${sample}" (required by "${pattern}").`,
            });
          }
        }
      }
    }
    const tracked = spawnSync("git", [
      "ls-files", "--",
      ":(glob)**/.scratch/**",
      ":(glob)**/.instance/**",
      ":(glob)docs/handoffs/**",
      ":(glob)**/instance.json",
      ":(glob)**/credentials.json",
      ":(glob)**/.dev.vars*",
      ":(glob)**/.env*",
    ], { cwd: root, encoding: "utf8" });
    if (tracked.error || tracked.status !== 0) {
      findings.push({
        rule: "ci-and-hygiene-invariants",
        file: ".gitignore",
        line: 1,
        message: `git ls-files failed (status=${tracked.status ?? "err"}): ${tracked.error?.message || tracked.stderr?.trim() || "unknown error"}.`,
      });
    } else {
      for (const file of tracked.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
        findings.push({
          rule: "ci-and-hygiene-invariants",
          file,
          line: 1,
          message: `Protected/local file "${file}" must never be tracked in git.`,
        });
      }
    }
  }
  return findings;
}

export function extractHorizontalScrollClasses(cssText) {
  const classes = new Set();
  const decoded = decodeCssEscapes(stripCssCommentsLinear(cssText));
  const blockRe = /([^{}]+)\{([^{}]+)\}/g;
  let m;
  while ((m = blockRe.exec(decoded)) !== null) {
    if (/overflow-x\s*:\s*(?:auto|scroll)\b/i.test(m[2])) {
      for (const hit of m[1].matchAll(/\.([^ \t\n\r\f.,>+~:#[\]{}()"']+)/gu)) {
        classes.add(hit[1]);
      }
    }
  }
  return classes;
}

function markdownHeadingSlugs(mdText) {
  const slugs = new Set();
  const counts = Object.create(null);
  let inFence = false;
  for (const line of mdText.split(/\r?\n/)) {
    if (/^(?:```|~~~)/.test(line.trim())) { inFence = !inFence; continue; }
    if (inFence) continue;
    const m = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (!m) continue;
    const raw = m[1]
      .replace(/`([^`]+)`/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s-]/gu, "")
      .trim()
      .replace(/\s+/g, "-");
    if (!raw) continue;
    const prev = counts[raw] ?? 0;
    counts[raw] = prev + 1;
    slugs.add(prev === 0 ? raw : `${raw}-${prev}`);
  }
  return slugs;
}

export function checkBrokenLocalDocLinks(root = ROOT) {
  const findings = [];
  const docFiles = [
    "AGENTS.md",
    "README.md",
    "CONTRIBUTING.md",
    "SECURITY.md",
    "docs/operator.md",
    "docs/privacy.md",
    "packages/cli/README.md",
  ];
  const inlineLinkRe = /\[[^\]]+\]\(([^)\s]+)\)/g;
  const refDefRe = /^\s*\[[^\]]+\]:\s*<?([^\s>]+)>?/gm;
  const slugCache = new Map();
  const slugsFor = (absPath) => {
    if (!slugCache.has(absPath)) slugCache.set(absPath, markdownHeadingSlugs(readFileSync(absPath, "utf8")));
    return slugCache.get(absPath);
  };
  for (const rel of docFiles) {
    const full = join(root, rel);
    if (!existsSync(full)) {
      findings.push({
        rule: "no-broken-local-doc-links",
        file: rel,
        line: 1,
        message: `Required shipping doc "${rel}" is missing.`,
      });
      continue;
    }
    const content = readFileSync(full, "utf8");
    const lines = content.split("\n");
    const checkTarget = (rawTarget, lineNo) => {
      if (/^(?:https?:|mailto:)/i.test(rawTarget)) return;
      const hashIdx = rawTarget.indexOf("#");
      const pathPart = hashIdx >= 0 ? rawTarget.slice(0, hashIdx) : rawTarget;
      const fragPart = hashIdx >= 0 ? rawTarget.slice(hashIdx + 1) : "";
      const resolved = pathPart ? resolve(dirname(full), pathPart) : full;
      if (!existsSync(resolved)) {
        findings.push({
          rule: "no-broken-local-doc-links",
          file: rel,
          line: lineNo,
          message: `Broken local markdown link "${rawTarget}" in ${rel}. Update or remove the reference.`,
        });
        return;
      }
      if (fragPart && resolved.endsWith(".md")) {
        const slugs = slugsFor(resolved);
        if (!slugs.has(fragPart.toLowerCase())) {
          findings.push({
            rule: "no-broken-local-doc-links",
            file: rel,
            line: lineNo,
            message: `Broken local markdown anchor "#${fragPart}" in "${rawTarget}" (${rel}).`,
          });
        }
      }
    };
    let inFence = false;
    for (let i = 0; i < lines.length; i++) {
      if (/^(?:```|~~~)/.test(lines[i].trim())) { inFence = !inFence; continue; }
      if (inFence) continue;
      for (const m of lines[i].matchAll(inlineLinkRe)) checkTarget(m[1], i + 1);
      for (const m of lines[i].matchAll(refDefRe)) checkTarget(m[1], i + 1);
    }
  }
  return findings;
}

export function lintSource(relPath, content, opts = {}) {
  const findings = [];
  const report = (rule, line, message) => findings.push({ rule, file: relPath, line, message });
  if (relPath === "src/ui/generated-assets.ts") return findings;
  const sf = ts.createSourceFile(relPath, content, ts.ScriptTarget.Latest, true, scriptKindFor(relPath));
  const inWorkerSrc = relPath.startsWith("src/");
  const inUiSrc = relPath.startsWith("src/ui/");
  const inSiteSrc = relPath.startsWith("site/src/");
  const inCliSrc = relPath.startsWith("packages/cli/src/");
  const inScripts = relPath.startsWith("scripts/");
  const isStrictTs = inWorkerSrc || inSiteSrc || inCliSrc;
  const scrollClasses = opts.scrollClasses ?? null;

  if (isStrictTs) {
    const lines = content.split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (/@ts-(?:ignore|expect-error|nocheck)\b/.test(lines[i])) {
        report("no-any-or-ts-suppression", i + 1, "Do not suppress TypeScript errors with @ts-ignore, @ts-expect-error or @ts-nocheck in source. Fix the types instead.");
      }
    }
  }

  const visit = (node) => {
    const isStaticResponseFactory = ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === "Response"
      && (node.expression.name.text === "json" || node.expression.name.text === "redirect" || node.expression.name.text === "error");
    if ((ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "Response") || isStaticResponseFactory) {
      if (inWorkerSrc && relPath !== "src/http.ts") {
        report("no-raw-response", lineOf(sf, node.getStart(sf)), "Do not construct raw Response objects outside src/http.ts. Use text(), json(), fail(), redirect(), noContent(), stream(), bytes(), or copyResponse() from ./http so BASE hardening headers are never dropped.");
      }
      if (inSiteSrc && !isInsideFunction(node, "withHeaders")) {
        const wrapped = node.parent && ts.isCallExpression(node.parent) && ts.isIdentifier(node.parent.expression) && node.parent.expression.text === "withHeaders";
        if (!wrapped) {
          report("no-raw-response", lineOf(sf, node.getStart(sf)), "Wrap every landing Response in withHeaders() so CSP and HSTS headers are never dropped.");
        }
      }
    }

    if (inSiteSrc && ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "fetch" && node.expression.expression.getText(sf).endsWith("ASSETS")) {
      const target = node.parent && ts.isAwaitExpression(node.parent) ? node.parent : node;
      const wrapped = target.parent && ts.isCallExpression(target.parent) && ts.isIdentifier(target.parent.expression) && target.parent.expression.text === "withHeaders";
      if (!wrapped) {
        report("no-raw-response", lineOf(sf, node.getStart(sf)), "Wrap every landing ASSETS.fetch() response in withHeaders() so CSP and HSTS headers are never dropped.");
      }
    }

    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const callee = node.expression.text;
      if (callee === "fetch" && (inWorkerSrc || inCliSrc || (inScripts && !relPath.startsWith("scripts/perf/")))) {
        const init = node.arguments[1];
        const isSendWrapper = relPath === "scripts/bench.ts" && isInsideFunction(node, "send");
        const isPacedWrapper = relPath === "scripts/smoke.mjs" && isInsideFunction(node, "paced");
        if (isSendWrapper || isPacedWrapper) {
          let spreadIdx = -1;
          let lastSpreadIdx = -1;
          let signalIdx = -1;
          let validSignal = false;
          if (init && ts.isObjectLiteralExpression(init)) {
            init.properties.forEach((prop, idx) => {
              if (ts.isSpreadAssignment(prop)) {
                lastSpreadIdx = idx;
                if (ts.isIdentifier(prop.expression) && prop.expression.text === "init") spreadIdx = idx;
              }
              if (ts.isPropertyAssignment(prop)) {
                const key = ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) ? prop.name.text : undefined;
                if (key === "signal") {
                  signalIdx = idx;
                  const sig = prop.initializer;
                  validSignal = Boolean(
                    ts.isCallExpression(sig) &&
                    ts.isPropertyAccessExpression(sig.expression) &&
                    ts.isIdentifier(sig.expression.expression) &&
                    sig.expression.expression.text === "AbortSignal" &&
                    sig.expression.name.text === "timeout",
                  );
                }
              }
            });
          }
          if (spreadIdx === -1 || signalIdx === -1 || !validSignal || lastSpreadIdx > signalIdx) {
            const fnName = isSendWrapper ? "send" : "paced";
            report("no-unsafe-fetch", lineOf(sf, node.getStart(sf)), `${fnName}() must spread \`...init\` before \`signal: AbortSignal.timeout(...)\` with no trailing spread on fetch().`);
          }
        } else {
          if (!init || !ts.isObjectLiteralExpression(init)) {
            report("no-unsafe-fetch", lineOf(sf, node.getStart(sf)), 'Pass an options object with `redirect: "manual"` and a timeout `signal` to fetch().');
          } else {
            const redir = objectProperty(init, "redirect");
            const sig = objectProperty(init, "signal");
            const redirIdx = init.properties.findIndex((p) => ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === "redirect");
            const trailingSpread = init.properties.some((p, idx) => ts.isSpreadAssignment(p) && idx > redirIdx);
            if (stringLiteral(redir) !== "manual" || trailingSpread) {
              report("no-unsafe-fetch", lineOf(sf, node.getStart(sf)), 'Set `redirect: "manual"` on fetch() after any spread so credentials and tokens are never forwarded across redirects.');
            }
            if (!sig && !hasObjectSpread(init)) {
              report("no-unsafe-fetch", lineOf(sf, node.getStart(sf)), "Set a deadline `signal` (e.g. `AbortSignal.timeout(...)`) on fetch() so a stalled endpoint cannot hang indefinitely.");
            }
          }
        }
      }
      if ((callee === "paced" && relPath === "scripts/smoke.mjs") || (callee === "send" && relPath === "scripts/bench.ts")) {
        const init = node.arguments[1];
        const redirIdx = init && ts.isObjectLiteralExpression(init)
          ? init.properties.findIndex((p) => ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === "redirect")
          : -1;
        const trailingSpread = init && ts.isObjectLiteralExpression(init) && init.properties.some((p, idx) => ts.isSpreadAssignment(p) && idx > redirIdx);
        if (!init || !ts.isObjectLiteralExpression(init) || stringLiteral(objectProperty(init, "redirect")) !== "manual" || trailingSpread) {
          report("no-unsafe-fetch", lineOf(sf, node.getStart(sf)), `Pass \`redirect: "manual"\` after any spread to ${callee}() so authenticated or probe requests never silently follow redirects.`);
        }
      }
    }

    if (inScripts && ts.isCallExpression(node) && ts.isIdentifier(node.expression) && (node.expression.text === "cf" || node.expression.text === "cfImpl")) {
      const lits = node.arguments.map(stringLiteral);
      const isWorkersList = lits[0] === "workers" && lits[1] === "list";
      const isAppsList = lits[0] === "zero-trust" && lits[1] === "access" && lits[2] === "applications" && lits[3] === "list";
      const isBucketsList = lits[0] === "r2" && lits[1] === "buckets" && lits[2] === "list";
      if (isWorkersList && !(relPath === "scripts/setup.mjs" && isInsideFunction(node, "listWorkers"))) {
        report("no-unpaginated-cf-list", lineOf(sf, node.getStart(sf)), "Use listWorkers(cf) from scripts/setup.mjs instead of calling cf('workers', 'list', ...) directly; cf pages silently.");
      }
      if (isAppsList && !(relPath === "scripts/setup.mjs" && isInsideFunction(node, "listApplications"))) {
        report("no-unpaginated-cf-list", lineOf(sf, node.getStart(sf)), "Use listApplications(cf) from scripts/setup.mjs instead of calling cf('zero-trust', 'access', 'applications', 'list', ...) directly; cf pages silently.");
      }
      if (isBucketsList && !(relPath === "scripts/setup.mjs" && isInsideFunction(node, "listBuckets"))) {
        report("no-unpaginated-cf-list", lineOf(sf, node.getStart(sf)), "Use listBuckets() in scripts/setup.mjs instead of calling cf('r2', 'buckets', 'list', ...) directly; cf pages silently.");
      }
      if ((lits.includes("delete") || lits.includes("revoke-tokens")) && !lits.includes("--force")) {
        report("no-cf-destructive-without-force", lineOf(sf, node.getStart(sf)), 'Pass `"--force"` to `cf ... delete` and `cf ... revoke-tokens`; without it, cf prints "Aborted." and still exits 0.');
      }
    }

    if (inScripts && ts.isArrayLiteralExpression(node)) {
      const lits = node.elements.map(stringLiteral);
      if (lits[0] === "info" && lits.includes("--installed")) {
        report("no-brew-info-installed", lineOf(sf, node.getStart(sf)), 'Do not pass `"--installed"` to `brew info`; pass the single formula name so spawnSync does not overflow its 1 MB buffer.');
      }
    }

    if ((inScripts || inWorkerSrc || inCliSrc) && ts.isVariableDeclaration(node) && node.initializer) {
      const init = node.initializer;
      const checkRawNumberCall = (expr) => {
        if (!ts.isCallExpression(expr) || !ts.isIdentifier(expr.expression) || expr.expression.text !== "Number") return false;
        const firstArg = expr.arguments[0];
        if (!firstArg) return false;
        const txt = firstArg.getText(sf);
        return txt.includes("process.env.") || /\barg\s*\(/.test(txt);
      };
      const targetExpr = ts.isConditionalExpression(init) ? (checkRawNumberCall(init.whenTrue) ? init.whenTrue : checkRawNumberCall(init.whenFalse) ? init.whenFalse : null) : (checkRawNumberCall(init) ? init : null);
      if (targetExpr) {
        const parentText = node.parent?.parent?.getText(sf) ?? "";
        if (!/isFinite|isSafeInteger/.test(parentText)) {
          report("no-unvalidated-env-number", lineOf(sf, targetExpr.getStart(sf)), "Do not coerce process.env or CLI arg with raw Number(...); validate with Number.isFinite() (e.g. parseFinite / parseNonNegative) so a typo cannot become NaN.");
        }
      }
    }

    if (inWorkerSrc) {
      if ((ts.isPropertyAccessExpression(node) && node.name.text === "access" && ts.isIdentifier(node.expression) && node.expression.text === "ctx")
        || (ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "ctx" && stringLiteral(node.argumentExpression) === "access")) {
        report("no-access-identity-bypass", lineOf(sf, node.getStart(sf)), "Never read identity from ctx.access. Verify Cf-Access-Jwt-Assertion through person() in src/access.ts.");
      }
      const lit = stringLiteral(node)?.toLowerCase();
      if (lit === "cf-access-authenticated-user-email" || lit === "cf_authorization") {
        report("no-access-identity-bypass", lineOf(sf, node.getStart(sf)), `Never trust "${stringLiteral(node)}" for identity. Verify Cf-Access-Jwt-Assertion through person() in src/access.ts.`);
      }
    }

    if (isStrictTs && node.kind === ts.SyntaxKind.AnyKeyword) {
      report("no-any-or-ts-suppression", lineOf(sf, node.getStart(sf)), "Do not use `any` in source code. Use `unknown` and narrow it.");
    }

    if ((relPath === "src/api.ts" && isInsideFunction(node, "queryFields")) || (relPath === "packages/cli/src/files.ts" && isInsideFunction(node, "parseMetadata"))) {
      if (ts.isVariableDeclaration(node) && node.initializer && ts.isObjectLiteralExpression(node.initializer) && node.initializer.properties.length === 0) {
        report("no-proto-pollutable-dict", lineOf(sf, node.initializer.getStart(sf)), "Initialize user-keyed dictionaries in queryFields/parseMetadata with `Object.create(null)`, never `{}`, so literal keys like `__proto__` are preserved.");
      }
    }

    if ((inWorkerSrc || inSiteSrc) && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node))) {
      const txt = node.text;
      if (/'unsafe-(?:inline|eval)'/i.test(txt)) {
        report("no-unsafe-inline-csp", lineOf(sf, node.getStart(sf)), "Never use 'unsafe-inline' or 'unsafe-eval' in CSP. Use SHA-256 hashes or Constructable Stylesheets.");
      }
      if (inWorkerSrc && /\ballow-modals\b/i.test(txt) && !(relPath === "src/index.ts" && (() => { let c = node.parent; while (c) { if (ts.isVariableDeclaration(c) && ts.isIdentifier(c.name) && c.name.text === "PRINT_HEADERS") return true; c = c.parent; } return false; })())) {
        report("no-allow-modals-outside-pdf", lineOf(sf, node.getStart(sf)), "Never grant `allow-modals` outside PRINT_HEADERS (/pdf) in src/index.ts.");
      }
      if (relPath === "src/pages.ts" && isInsideCssVariable(node)) {
        const decodedCss = decodeCssEscapes(stripCssCommentsLinear(txt));
        if (/\burl\s*\(|@font-face\b|@import\b/i.test(decodedCss)) {
          report("no-css-url-or-font-face", lineOf(sf, node.getStart(sf)), "Do not use url(), @font-face, or @import in Instance CSS. Use system fonts and CSS gradients only.");
        }
      }
    }

    if (relPath === "src/index.ts" && ts.isIdentifier(node) && node.text === "PRINT_HEADERS") {
      const isDecl = ts.isVariableDeclaration(node.parent) && node.parent.name === node;
      const isPrintTextCall = ts.isCallExpression(node.parent)
        && ts.isIdentifier(node.parent.expression) && node.parent.expression.text === "text"
        && node.parent.arguments[3] === node
        && node.parent.arguments[1] && ts.isCallExpression(node.parent.arguments[1])
        && ts.isIdentifier(node.parent.arguments[1].expression) && node.parent.arguments[1].expression.text === "withPrintHelper"
        && isInsideFunction(node, "serveShare");
      if (!isDecl && !isPrintTextCall) {
        report("no-allow-modals-outside-pdf", lineOf(sf, node.getStart(sf)), "PRINT_HEADERS (which grants allow-modals) may only be passed to text(..., withPrintHelper(...), ..., PRINT_HEADERS) in serveShare().");
      }
    }

    if (inUiSrc && ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "toFixed") {
      report("no-unlocalized-tofixed", lineOf(sf, node.getStart(sf)), "Do not use .toFixed() in src/ui/; format numbers with Intl.NumberFormat(lang, ...) so pt-BR renders localized decimal separators.");
    }

    if (inUiSrc && scrollClasses && scrollClasses.size > 0 && ts.isCallExpression(node)
      && ts.isIdentifier(node.expression) && node.expression.text === "el"
      && node.arguments.length >= 2 && ts.isObjectLiteralExpression(node.arguments[1])) {
      const attrs = node.arguments[1];
      const clsNode = objectProperty(attrs, "class");
      const clsText = stringLiteral(clsNode);
      if (clsText) {
        let usesScrollClass = false;
        for (const cls of scrollClasses) {
          const escaped = cls.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          if (new RegExp(`(?:^|[ \\t\\n\\r\\f])${escaped}(?:$|[ \\t\\n\\r\\f])`, "u").test(clsText)) usesScrollClass = true;
        }
        const hasTabIndex = Boolean(objectProperty(attrs, "tabindex") || objectProperty(attrs, "tabIndex"));
        if (usesScrollClass && !hasTabIndex) {
          report("no-unfocusable-scroll-region", lineOf(sf, node.getStart(sf)), "Horizontally scrollable containers in src/ui/ must include tabindex/tabIndex so keyboard users can scroll overflowing columns (WCAG 2.1.1).");
        }
      }
    }

    if (inUiSrc && scrollClasses && scrollClasses.size > 0 && (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))) {
      let usesScrollClass = false;
      let hasTabIndex = false;
      for (const prop of node.attributes.properties) {
        if (!ts.isJsxAttribute(prop) || !ts.isIdentifier(prop.name)) continue;
        const attrName = prop.name.text;
        if (attrName === "tabIndex") hasTabIndex = true;
        if (attrName === "className" && prop.initializer) {
          const text = prop.initializer.getText(sf);
          for (const cls of scrollClasses) {
            const escaped = cls.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            if (new RegExp(`(?:^|[ \\t\\n\\r\\f"'\\x60])${escaped}(?:$|[ \\t\\n\\r\\f"'\\x60])`, "u").test(text)) usesScrollClass = true;
          }
        }
      }
      if (usesScrollClass && !hasTabIndex) {
        report("no-unfocusable-scroll-region", lineOf(sf, node.getStart(sf)), "Horizontally scrollable containers in src/ui/ must include tabIndex={0} so keyboard users can scroll overflowing columns (WCAG 2.1.1).");
      }
    }

    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const method = node.expression.name.text;
      if (relPath === "src/access.ts") {
        const isUnicodeMethod = method === "trim" || method === "trimStart" || method === "trimEnd"
          || method === "toLowerCase" || method === "toLocaleLowerCase" || method === "toUpperCase" || method === "toLocaleUpperCase";
        if (isUnicodeMethod && !isAsciiCharLowercaseCall(node, sf)) {
          report("no-unicode-email-fold", lineOf(sf, node.getStart(sf)), "Never apply Unicode-wide trim()/toLowerCase() to sign-in email claims in src/access.ts; trim only [ \\t] and lowercase only [A-Z].");
        }
      } else if ((relPath === "src/config.ts" || relPath === "src/ui/components/EmailInput.tsx" || relPath === "src/ui/email-tag.ts" || relPath === "scripts/setup.mjs")
        && (method === "toLowerCase" || method === "toLocaleLowerCase")
        && !isAsciiCharLowercaseCall(node, sf)) {
        const recv = node.expression.expression.getText(sf);
        const isSetupRejectionGuard = relPath === "scripts/setup.mjs"
          && recv === "folded"
          && node.parent && ts.isBinaryExpression(node.parent)
          && node.parent.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken;
        if (!isSetupRejectionGuard && (/\b(?:email|folded)\b/i.test(recv) || relPath === "src/ui/components/EmailInput.tsx" || relPath === "src/ui/email-tag.ts")) {
          report("no-unicode-email-fold", lineOf(sf, node.getStart(sf)), "Lowercase emails only in ASCII A-Z via `.replace(/[A-Z]/g, (c) => c.toLowerCase())`, never Unicode-wide `.toLowerCase()`.");
        }
      }
    }

    ts.forEachChild(node, visit);
  };
  visit(sf);
  return findings;
}

export function lintRepo(root = ROOT) {
  const dirs = ["src", "site/src", "packages/cli/src", "scripts"];
  const findings = [];
  const cssFiles = [...walk(join(root, "src"), /\.css$/), ...walk(join(root, "site/public"), /\.css$/)];
  const scrollClasses = new Set();
  for (const full of cssFiles) {
    const rel = relative(root, full).replace(/\\/g, "/");
    const css = readFileSync(full, "utf8");
    findings.push(...lintCss(rel, css));
    if (rel.startsWith("src/ui/")) {
      for (const cls of extractHorizontalScrollClasses(css)) scrollClasses.add(cls);
    }
  }
  for (const dir of dirs) {
    for (const full of walk(join(root, dir))) {
      const rel = relative(root, full).replace(/\\/g, "/");
      findings.push(...lintSource(rel, readFileSync(full, "utf8"), { scrollClasses }));
    }
  }
  findings.push(...checkDesignTokenSync(root));
  findings.push(...checkLandingBytes(root));
  findings.push(...checkCiAndHygiene(root));
  findings.push(...checkBrokenLocalDocLinks(root));
  const { mismatches } = checkVersionSync(root);
  for (const m of mismatches) {
    findings.push({ rule: "version-in-sync", file: "package.json", line: 1, message: `${m}. Fix: run \`pnpm run version:sync && pnpm run cli:formula\`.` });
  }
  return findings;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const findings = lintRepo(ROOT);
  if (findings.length) {
    for (const f of findings) console.error(`${f.file}:${f.line} [${f.rule}] ${f.message}`);
    console.error(`\n${findings.length} lint error(s) found.`);
    process.exit(1);
  }
  console.log("Lint passed: 0 violations across src/, site/src/, packages/cli/src/, scripts/ and version sync.");
}
