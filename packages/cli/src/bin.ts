#!/usr/bin/env node
import { basename, extname } from "node:path";
import { parseArgs, type ParseArgsConfig } from "node:util";
import { InstanceApi, isVisibility, type ShareSettings, type Share, type Fields } from "./api.js";
import { attenuateCapability, type CapRole } from "./capability.js";
import { checkToken, checkWritable, forget, instanceOrigin, paths, resolve, save, selectInstance, type Paths } from "./config.js";
import { CliError, exitCodeFor } from "./errors.js";
import { loadPublishableCas, parseExpires, parseMetadata } from "./files.js";
import { readHidden, readStdin } from "./prompt.js";
import { setAgent, VERSION } from "./useragent.js";

for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EPIPE") process.exit(0);
    throw err;
  });
}

const AGENT_ENV_VARS: ReadonlyArray<readonly [string, string]> = [
  ["CLAUDECODE", "claude-code"], ["CLAUDE_CODE", "claude-code"], ["CURSOR_AGENT", "cursor"], ["CODEX", "codex"],
  ["CODEX_AGENT", "codex"], ["OPENAI_CODEX", "codex"], ["OPENCODE", "opencode"], ["AIDER", "aider"], ["CLINE", "cline"],
  ["WINDSURF_AGENT", "windsurf"], ["GITHUB_COPILOT", "github-copilot"], ["AMAZON_Q", "amazon-q"], ["AWS_Q_DEVELOPER", "amazon-q"],
  ["GEMINI_CODE_ASSIST", "gemini-code-assist"], ["SRC_CODY", "sourcegraph-cody"], ["PI_CODING_AGENT", "pi"], ["AMP_CODE", "amp"],
  ["DEVIN", "devin"], ["AGENT", "generic-agent"],
];

function detectAgent(env: NodeJS.ProcessEnv): string | null {
  if (env.FORCE_AGENT_MODE) return "forced";
  for (const [key, name] of AGENT_ENV_VARS) if (env[key]) return name;
  return null;
}

const PUBLIC_SCOPE = "Making a Share public opens every retained Version and every later Version while it stays public. To share only the current content, publish it as a new Share.";

const HELP = `htmlgate ${VERSION}: publish HTML to your htmlgate Instance and get a URL.

Usage:
  htmlgate login <instance-url> [--token-stdin]
  htmlgate logout [<instance-url>]
  htmlgate status
  htmlgate publish <page.html | site.zip | folder> [--title <t>] [--description <d>] [--metadata k=v]...
                   [--upsert | --slug <slug> | --key <key>] [--if-match <v>] [--zip] [--provenance <json>]
                   [--expires <30d|12h|2026-12-31|never>]
  htmlgate update <slug> [--file <f>] [--title <t>] [--description <d>] [--metadata k=v]... [--clear-metadata]
                  [--if-match <v>] [--zip] [--provenance <json>] [--expires <when>]
  htmlgate clone <slug> [--version <n>] [--title <t>] [--description <d>] [--metadata k=v]...
                 [--provenance <json>] [--expires <when>]
  htmlgate diff <slug> <from-version> <to-version>
  htmlgate list [--metadata k=v]... [--public | --gated] [-n <count>]
  htmlgate url <slug>
  htmlgate delete <slug>
  htmlgate public <slug>
  htmlgate gate <slug>
  htmlgate settings <slug> [--visibility private|public|restricted|gated]
                   [--metadata k=v ... | --clear-metadata] [--email <address> ... | --clear-emails]
  htmlgate versions <slug>
  htmlgate tokens list
  htmlgate tokens revoke <id>
  htmlgate tokens attenuate [--token <tok>] [--role full|publisher|slug_writer] [--slug <slug>]
                            [--expires <7d|12h|2026-12-31>] [--max-expiry-days <n>] [--allow-public-write] [--bearer]

${PUBLIC_SCOPE}

Global options: --output text|json, --help, --version
Sign-in: \`htmlgate login\`, or $HTMLGATE_URL with $HTMLGATE_TOKEN. Exit codes: 2 auth, 3 forbidden,
4 not found, 5 limit, 6 too large, 7 bad arguments, 8 network or server.
`;

const redact = (s: string) => s.replace(/hg_[A-Za-z0-9]{40}/g, "hg_…");
const redactSecrets = (s: string) => redact(s).replace(/hgcap1[dpb]\.[A-Za-z0-9_.-]+/g, "hgcap1…");

let json = detectAgent(process.env) !== null;

const printable = (s: string) => s.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "");
const cell = (s: string) => s.replace(/[\t\n]/g, " ");
const safeJson = (v: unknown) =>
  JSON.stringify(v).replace(/[\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

function emit(payload: unknown, text: () => string, stream: NodeJS.WriteStream = process.stdout): void {
  stream.write(redactSecrets(json ? safeJson(payload) + "\n" : printable(text())));
}

function die(err: unknown): never {
  const e = err instanceof CliError ? err : new CliError("unknown", err instanceof Error ? err.message : String(err));
  const body: Record<string, unknown> = { code: e.code, message: e.message };
  if (e.hint) body.hint = e.hint;
  if (e.details) body.details = e.details;
  emit({ error: body }, () => `error: ${cell(e.message)}  [${cell(e.code)}]\n` + (e.hint ? `hint:  ${cell(e.hint)}\n` : ""), process.stderr);
  process.exit(exitCodeFor(e.code));
}

const GLOBAL = {
  output: { type: "string" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
} as const satisfies ParseArgsConfig["options"];

const TOKEN_OPTIONS = {
  token: { type: "string" },
  role: { type: "string" },
  slug: { type: "string" },
  expires: { type: "string" },
  "max-expiry-days": { type: "string" },
  "allow-public-write": { type: "boolean" },
  bearer: { type: "boolean" },
} as const satisfies ParseArgsConfig["options"];

const OPTIONS = {
  login: { "token-stdin": { type: "boolean" } },
  logout: {},
  status: {},
  publish: { title: { type: "string" }, description: { type: "string" }, metadata: { type: "string", multiple: true }, upsert: { type: "boolean" }, slug: { type: "string" }, key: { type: "string" }, "if-match": { type: "string" }, zip: { type: "boolean" }, provenance: { type: "string" }, expires: { type: "string" } },
  update: { file: { type: "string" }, title: { type: "string" }, description: { type: "string" }, metadata: { type: "string", multiple: true }, "clear-metadata": { type: "boolean" }, "if-match": { type: "string" }, zip: { type: "boolean" }, provenance: { type: "string" }, expires: { type: "string" } },
  clone: { version: { type: "string" }, title: { type: "string" }, description: { type: "string" }, metadata: { type: "string", multiple: true }, provenance: { type: "string" }, expires: { type: "string" } },
  diff: {},
  list: { metadata: { type: "string", multiple: true }, public: { type: "boolean" }, gated: { type: "boolean" }, limit: { type: "string", short: "n" } },
  settings: {
    visibility: { type: "string" },
    metadata: { type: "string", multiple: true }, "clear-metadata": { type: "boolean" },
    email: { type: "string", multiple: true }, "clear-emails": { type: "boolean" },
  },
  url: {}, delete: {}, public: {}, gate: {}, versions: {}, tokens: TOKEN_OPTIONS, token: TOKEN_OPTIONS,
} as const satisfies Record<string, ParseArgsConfig["options"]>;

type Command = keyof typeof OPTIONS;
type Values = Record<string, string | boolean | string[] | undefined>;
const isCommand = (s: string | undefined): s is Command => s !== undefined && Object.hasOwn(OPTIONS, s);

function parse(argv: string[]) {
  const first = parseArgs({ args: argv, options: GLOBAL, strict: false, allowPositionals: true });
  if (first.values.output === "json" || first.values.output === "text") json = first.values.output === "json";
  const name = first.positionals[0];
  if (first.values.version === true) return { cmd: "version" as const };
  if (first.values.help === true || name === undefined) return { cmd: "help" as const, error: name === undefined && first.values.help !== true };
  if (!isCommand(name)) throw new CliError("invalid_arg", `Unknown command "${name}".`, { hint: "Run `htmlgate --help`." });
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: { ...GLOBAL, ...OPTIONS[name] }, strict: true, allowPositionals: true });
  } catch (e) {
    throw new CliError("invalid_arg", name === "settings" ? "Invalid settings options." : (e as Error).message, { hint: "Run `htmlgate --help`." });
  }
  const output = parsed.values.output;
  if (output !== undefined && output !== "json" && output !== "text") throw new CliError("invalid_arg", "--output is text or json.");
  if (output !== undefined) json = output === "json";
  return { cmd: name, args: parsed.positionals.slice(1), values: parsed.values as Values };
}

function arg(args: string[], i: number, what: string): string {
  const v = args[i];
  if (v === undefined || v === "") throw new CliError("invalid_arg", `Missing ${what}.`, { hint: "Run `htmlgate --help`." });
  return v;
}

const shareSlug = (args: string[]) => arg(args, 0, "the Share's slug");

function maxArgs(args: string[], max: number): void {
  if (args.length > max) throw new CliError("invalid_arg", `Unexpected argument "${args[max]}".`, { hint: "Run `htmlgate --help`." });
}

const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const list = (v: unknown) => (Array.isArray(v) ? v : []);
function replacementMetadata(values: Values): Record<string, string> | undefined {
  const metadata = list(values.metadata);
  if (metadata.length && values["clear-metadata"]) throw new CliError("invalid_arg", "--metadata and --clear-metadata are mutually exclusive.");
  return values["clear-metadata"] ? {} : metadata.length ? parseMetadata(metadata) : undefined;
}
const defaultTitle = (file: string) => basename(file, extname(file)) || "untitled";
const minute = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");
const expiresText = (at: number | null | undefined) => (typeof at === "number" ? minute(at) + " UTC" : "never");
const expiresOf = (v: Values): { expires_at?: number | null } =>
  typeof v.expires === "string" ? { expires_at: parseExpires(v.expires, Date.now()) } : {};

async function connect(p: Paths): Promise<InstanceApi> {
  return (await signedIn(p)).api;
}

async function signedIn(p: Paths) {
  const c = await resolve(p, process.env);
  return { ...c, api: new InstanceApi(c.api_url, c.token) };
}

async function login(p: Paths, args: string[], values: Values) {
  maxArgs(args, 1);
  const envUrl = process.env.HTMLGATE_URL?.trim();
  const envToken = process.env.HTMLGATE_TOKEN?.trim();
  const raw = args[0] ?? envUrl;
  if (!raw) throw new CliError("invalid_arg", "Name the Instance to sign in to: htmlgate login <instance-url>.");
  const origin = instanceOrigin(raw);
  await checkWritable(p);
  let token: string;
  if (values["token-stdin"] === true) token = await readStdin();
  else if (envToken && envUrl && instanceOrigin(envUrl) === origin) token = envToken;
  else if (process.stdin.isTTY && process.stderr.isTTY) {
    process.stderr.write(`Create a token at ${origin}/tokens, then paste it here.\n`);
    token = await readHidden("Token: ");
  } else {
    throw new CliError("auth_required", "No token to sign in with.", {
      hint: `Create one at ${origin}/tokens, then pass it on stdin with --token-stdin, or in HTMLGATE_TOKEN with HTMLGATE_URL=${origin}.`,
    });
  }
  token = checkToken(token.trim());
  await new InstanceApi(origin, token).listShares({ pageSize: 1 });
  await save(p, origin, token);
  emit({ api_url: origin, saved: p.store }, () => `Signed in to ${origin}. The token is in ${p.store}.\n`);
}

function parseIfMatchFlag(raw: string | undefined, targetSlug?: string): string | undefined {
  if (raw === undefined) return undefined;
  const s = raw.trim();
  if (!s) throw new CliError("invalid_arg", "--if-match cannot be blank.");
  if (s === "*") return s;
  const quotedScoped = /^"([A-Za-z0-9]{12})-v([1-9][0-9]*)"$/.exec(s);
  if (quotedScoped) return s;
  const bareScoped = /^([A-Za-z0-9]{12})-v([1-9][0-9]*)$/.exec(s);
  if (bareScoped) return `"${bareScoped[1]}-v${bareScoped[2]}"`;
  if (targetSlug !== undefined) {
    const m = /^"?v?([1-9][0-9]*)"?$/.exec(s);
    if (m) return `"${targetSlug}-v${m[1]}"`;
  }
  throw new CliError("invalid_arg", `Invalid --if-match "${raw}". Pass "<slug>-v<n>" (e.g. "AbCdEfGhIjKl-v1") or "*".`);
}

function parseProvenanceFlag(raw: string | undefined): Record<string, unknown> | undefined {
  if (raw === undefined) return undefined;
  let obj: unknown;
  try {
    obj = JSON.parse(raw);
  } catch {
    throw new CliError("invalid_arg", "--provenance must be valid JSON.");
  }
  if (typeof obj !== "object" || obj === null || Array.isArray(obj)) {
    throw new CliError("invalid_arg", "--provenance must be a JSON object.");
  }
  return obj as Record<string, unknown>;
}

function parsePublishFlags(args: string[], v: Values) {
  maxArgs(args, 1);
  const file = arg(args, 0, "the HTML file, .zip or folder to publish");
  const slug = str(v.slug);
  if (slug === "") throw new CliError("invalid_arg", "--slug needs the Share's slug.");
  const publishKey = str(v.key);
  if (publishKey !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(publishKey)) {
    throw new CliError("invalid_arg", `Invalid --key "${publishKey}". Use 1 to 128 URL-safe characters.`);
  }
  const metadata = parseMetadata(list(v.metadata));
  const hasMeta = Object.keys(metadata).length > 0;
  if ((slug ? 1 : 0) + (v.upsert ? 1 : 0) + (publishKey ? 1 : 0) > 1) {
    throw new CliError("invalid_arg", "--slug, --upsert, and --key are mutually exclusive.");
  }
  if (v.upsert && !hasMeta) throw new CliError("invalid_arg", "--upsert needs at least one --metadata key=value to match on.");
  const rawIfMatch = str(v["if-match"]);
  const provenance = parseProvenanceFlag(str(v.provenance));
  const given = str(v.title)?.trim();
  const description = str(v.description);
  const fields: Fields = {
    ...(given ? { title: given } : {}),
    ...(description ? { description } : {}),
    ...(provenance ? { provenance } : {}),
    ...expiresOf(v),
  };
  return { file, slug, publishKey, metadata, hasMeta, rawIfMatch, given, fields };
}

async function resolveUpsertTarget(api: InstanceApi, metadata: Record<string, string>): Promise<{ target: string | undefined; matched: boolean }> {
  const found = await api.listShares({ metadata, pageSize: 10 });
  if (found.total > 1) {
    throw new CliError("ambiguous_upsert", `${found.total} Shares match that metadata: ${found.data.map((d) => d.slug).join(", ")}. The CLI will not guess which to update.`, {
      hint: "Use --slug to name one, or delete the extras.",
    });
  }
  const target = found.data[0]?.slug;
  return { target, matched: target !== undefined };
}

async function publish(p: Paths, args: string[], v: Values) {
  const { file, slug, publishKey, metadata, hasMeta, rawIfMatch, given, fields } = parsePublishFlags(args, v);
  const upfrontIfMatch = rawIfMatch !== undefined && slug === undefined && !v.upsert ? parseIfMatchFlag(rawIfMatch) : undefined;
  const { filePath, content } = await loadPublishableCas(file, v.zip === true);
  const api = await connect(p);

  if (publishKey !== undefined) {
    const res = await api.upsertByKey(publishKey, content, {
      ...fields,
      title: given || defaultTitle(filePath),
      ...(hasMeta ? { metadata } : {}),
    }, upfrontIfMatch);
    emit(
      { url: res.share.url, slug: res.share.slug, key: publishKey, created: res.created, latest_version: res.share.latest_version, etag: `"${res.share.slug}-v${res.share.latest_version}"`, kind: content.kind, expires_at: res.share.expires_at },
      () => cell(res.share.url) + "\n" + (process.stdout.isTTY ? `${res.created ? "created" : "updated"} v${res.share.latest_version}\n` : ""),
    );
    return;
  }

  let target = slug;
  let matched: boolean | undefined;
  if (v.upsert) ({ target, matched } = await resolveUpsertTarget(api, metadata));
  const ifMatch = parseIfMatchFlag(rawIfMatch, target);
  if (ifMatch !== undefined && !target) {
    throw new CliError("invalid_arg", "--if-match requires --slug, --key, or an existing Share matched by --upsert.");
  }
  const d = target
    ? await api.replace(target, content, matched ? fields : { ...fields, ...(hasMeta ? { metadata } : {}) }, ifMatch)
    : await api.publish(content, { ...fields, title: given || defaultTitle(filePath), ...(hasMeta ? { metadata } : {}) });
  emit({ url: d.url, slug: d.slug, kind: content.kind, expires_at: d.expires_at, ...(matched !== undefined ? { matched } : {}) },
    () => cell(d.url) + "\n" + (process.stdout.isTTY ? `expires: ${expiresText(d.expires_at)}\n` : ""));
}

async function update(p: Paths, args: string[], v: Values) {
  maxArgs(args, 1);
  const slug = shareSlug(args);
  const metadata = replacementMetadata(v);
  const title = str(v.title);
  const description = str(v.description);
  const provenance = parseProvenanceFlag(str(v.provenance));
  const ifMatch = parseIfMatchFlag(str(v["if-match"]), slug);
  const fields: Fields = {
    ...(title !== undefined ? { title } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(metadata ? { metadata } : {}),
    ...(provenance ? { provenance } : {}),
    ...expiresOf(v),
  };
  const file = str(v.file);
  if (!file && Object.keys(fields).length === 0) {
    throw new CliError("invalid_arg", "update needs --file, --title, --description, --metadata, --clear-metadata or --expires.");
  }
  const content = file ? (await loadPublishableCas(file, v.zip === true)).content : undefined;
  if ((content?.kind === "site" || content?.kind === "site_cas") && v["clear-metadata"]) {
    throw new CliError("invalid_arg", "--clear-metadata cannot go with a site's --file.", { hint: "Run update --clear-metadata on its own first." });
  }
  if (!content && ifMatch) throw new CliError("invalid_arg", "--if-match requires --file on update.");
  if (!content && provenance) throw new CliError("invalid_arg", "--provenance requires --file on update.");
  const api = await connect(p);
  const d = content !== undefined ? await api.replace(slug, content, fields, ifMatch) : await api.patch(slug, fields);
  const mode = content !== undefined ? "put" : "patch";
  emit({ url: d.url, slug: d.slug, mode, latest_version: d.latest_version }, () => `${mode === "put" ? "updated (new version)" : "patched"}: ${cell(d.url)}\n`);
}

const MAX_LIST_PAGES = 500;
// A listing keeps every row until it prints. Real rows are a few hundred characters, so past this the Instance is
// trying to exhaust memory rather than answering.
const MAX_LIST_CHARS = 64 * 1024 * 1024;

type ShareListRow = Pick<Share, "slug" | "title" | "url" | "public" | "visibility" | "metadata"> & { updated_at: string; expires_at: string | null };

const shareRow = (d: Share): ShareListRow => ({
  slug: d.slug, title: d.title, url: d.url, public: d.public, visibility: d.visibility, updated_at: new Date(d.updated_at).toISOString(), metadata: d.metadata ?? {},
  expires_at: typeof d.expires_at === "number" ? new Date(d.expires_at).toISOString() : null,
});

async function listShares(p: Paths, args: string[], v: Values) {
  maxArgs(args, 0);
  if (v.public && v.gated) throw new CliError("invalid_arg", "--public and --gated are mutually exclusive.");
  const limitRaw = str(v.limit);
  if (limitRaw !== undefined && !/^[1-9][0-9]*$/.test(limitRaw)) throw new CliError("invalid_arg", `-n must be a positive whole number (got ${limitRaw}).`);
  const limit = limitRaw === undefined ? Infinity : Number(limitRaw);
  const metadata = parseMetadata(list(v.metadata));
  const api = await connect(p);
  const out: ShareListRow[] = [];
  let chars = 0;
  const pageSize = Number.isFinite(limit) ? Math.min(200, limit) : 200;
  for (let page = 1; out.length < limit; page++) {
    if (page > MAX_LIST_PAGES) throw new CliError("bad_response", `The Instance kept returning pages past ${MAX_LIST_PAGES}.`);
    const res = await api.listShares({ page, pageSize, metadata, ...(v.public ? { public: true } : v.gated ? { public: false } : {}) });
    for (const d of res.data.slice(0, limit - out.length)) {
      const row = shareRow(d);
      chars += JSON.stringify(row).length;
      if (chars > MAX_LIST_CHARS) throw new CliError("bad_response", `The Instance's list ran past ${MAX_LIST_CHARS} characters, which no real list needs.`);
      out.push(row);
    }
    if (page >= res.totalPages || res.data.length === 0) break;
  }
  emit(out, () => {
    if (out.length === 0) return "(no shares)\n";
    if (process.stdout.isTTY) {
      return table(out.map((r) => [r.slug, r.visibility, r.updated_at.slice(0, 16).replace("T", " "), r.expires_at?.slice(0, 10) ?? "never", r.title, r.url]),
        ["SLUG", "STATE", "UPDATED", "EXPIRES", "TITLE", "URL"]);
    }
    return out.map((r) => [r.slug, r.updated_at, r.title, r.url].map(cell).join("\t")).join("\n") + "\n";
  });
}

// A column pads to its widest cell up to this, so one long cell cannot pad every other row to its length.
const MAX_COLUMN_WIDTH = 200;

function table(cells: string[][], head: string[]): string {
  const rows = cells.map((r) => r.map(cell));
  const widths = head.map((h, i) => rows.reduce((w, r) => Math.max(w, Math.min((r[i] ?? "").length, MAX_COLUMN_WIDTH)), h.length));
  const line = (r: string[]) => r.map((c, i) => c.padEnd(widths[i]!)).join("  ").trimEnd();
  return [line(head), ...rows.map(line)].join("\n") + "\n";
}

async function attenuateToken(p: Paths, args: string[], v: Values) {
  maxArgs(args, 1);
  const roleRaw = str(v.role);
  if (roleRaw !== undefined && roleRaw !== "full" && roleRaw !== "publisher" && roleRaw !== "slug_writer") {
    throw new CliError("invalid_arg", `Invalid --role "${roleRaw}". Use full, publisher, or slug_writer.`);
  }
  const role: CapRole | undefined = roleRaw;
  const slug = str(v.slug);
  const expiresRaw = str(v.expires);
  let exp: number | undefined;
  if (expiresRaw !== undefined) {
    const parsedExp = parseExpires(expiresRaw, Date.now());
    if (parsedExp === null) throw new CliError("invalid_arg", "--expires cannot be 'never' when narrowing a capability.");
    exp = parsedExp;
  }
  const maxExpRaw = str(v["max-expiry-days"]);
  let maxExpiryDays: number | undefined;
  if (maxExpRaw !== undefined) {
    if (!/^[1-9][0-9]{0,3}$/.test(maxExpRaw) || Number(maxExpRaw) > 3650) {
      throw new CliError("invalid_arg", `Invalid --max-expiry-days "${maxExpRaw}". Expected 1 to 3650.`);
    }
    maxExpiryDays = Number(maxExpRaw);
  }
  const rawParent = str(v.token);
  const parentToken = rawParent === "-"
    ? (await readStdin()).trim()
    : rawParent !== undefined
      ? rawParent.trim()
      : (await resolve(p, process.env)).token;
  const derived = await attenuateCapability(parentToken, {
    ...(role !== undefined ? { role } : {}),
    ...(slug !== undefined ? { slug } : {}),
    ...(exp !== undefined ? { exp } : {}),
    ...(maxExpiryDays !== undefined ? { maxExpiryDays } : {}),
    ...(v["allow-public-write"] === true ? { allowPublicWrite: true } : {}),
    ...(v.bearer === true ? { bearer: true } : {}),
  });
  const out = { token: derived, kind: v.bearer === true ? "bearer" : "delegatable", ...(role ? { role } : {}), ...(slug ? { slug } : {}), ...(exp !== undefined ? { expires_at: exp } : {}) };
  process.stdout.write(json ? safeJson(out) + "\n" : derived + "\n");
}

async function tokens(p: Paths, args: string[], v: Values) {
  const sub = arg(args, 0, "tokens list, tokens revoke <id>, or tokens attenuate");
  if (sub === "attenuate") return attenuateToken(p, args, v);
  if (sub !== "list" && sub !== "revoke") throw new CliError("invalid_arg", `Unknown tokens command "${sub}". Use list, revoke, or attenuate.`);
  for (const key of ["token", "role", "slug", "expires", "max-expiry-days", "allow-public-write", "bearer"] as const) {
    if (v[key] !== undefined) throw new CliError("invalid_arg", `--${key} only applies to tokens attenuate.`);
  }
  maxArgs(args, sub === "list" ? 1 : 2);
  const id = sub === "revoke" ? arg(args, 1, "the token id from `htmlgate tokens list`") : "";
  if (sub === "revoke" && !/^[0-9a-f]{12}$/.test(id)) throw new CliError("invalid_token_id", `"${id}" is not a token id: 12 hex characters, from \`htmlgate tokens list\`.`);
  const api = await connect(p);
  if (sub === "list") {
    const all = await api.tokens();
    emit(all, () => table(all.map((t) => [t.id, t.name, t.revoked_at ? "revoked" : "live", t.last_used_at ? minute(t.last_used_at) : "never"]), ["ID", "NAME", "STATE", "LAST USED"]));
  } else {
    await api.revokeToken(id);
    emit({ revoked: true, id }, () => `revoked ${id}\n`);
  }
}

async function runSettings(p: Paths, args: string[], values: Values) {
  if (args.length > 1) throw new CliError("invalid_arg", "Pass a single Share slug to settings.");
  const slug = shareSlug(args);
  const patch: Partial<ShareSettings> = {};
  if (values.visibility !== undefined) {
    if (!isVisibility(values.visibility)) throw new CliError("invalid_arg", "--visibility must be private, public, restricted or gated.");
    patch.visibility = values.visibility;
  }
  const tags = replacementMetadata(values);
  if (tags !== undefined) patch.tags = tags;
  if (Array.isArray(values.email)) {
    if (values["clear-emails"]) throw new CliError("invalid_arg", "--email and --clear-emails are mutually exclusive.");
    if (values.email.some((email) => !email.trim())) throw new CliError("invalid_arg", "--email requires a nonblank value.");
    patch.emails = values.email;
  } else if (values["clear-emails"]) {
    patch.emails = [];
  }
  if (patch.visibility === "public" && !json && process.stdin.isTTY && process.stderr.isTTY) process.stderr.write(PUBLIC_SCOPE + "\n");
  const settings = await (await connect(p)).settings(slug, Object.keys(patch).length ? patch : undefined);
  return emit(settings, () => `Visibility: ${settings.visibility}\nTags: ${safeJson(settings.tags)}\nEmails: ${safeJson(settings.emails)}\n`);
}

async function runClone(p: Paths, args: string[], values: Values) {
  maxArgs(args, 1);
  const slug = shareSlug(args);
  const rawVer = str(values.version);
  if (rawVer !== undefined && !/^[1-9][0-9]{0,8}$/.test(rawVer)) {
    throw new CliError("invalid_arg", `--version "${rawVer}" must be a positive integer.`);
  }
  const meta = parseMetadata(list(values.metadata));
  const provenance = parseProvenanceFlag(str(values.provenance));
  const title = str(values.title)?.trim();
  const description = str(values.description);
  const d = await (await connect(p)).clone(slug, {
    ...(rawVer !== undefined ? { version: Number(rawVer) } : {}),
    ...(title ? { title } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(Object.keys(meta).length ? { metadata: meta } : {}),
    ...(provenance ? { provenance } : {}),
    ...expiresOf(values),
  });
  return emit({ url: d.url, slug: d.slug, visibility: d.visibility, cloned_from: slug }, () => `${cell(d.url)}\n`);
}

async function runDiff(p: Paths, args: string[]) {
  maxArgs(args, 3);
  const slug = shareSlug(args);
  const fromRaw = args[1];
  const toRaw = args[2];
  if (!fromRaw || !toRaw || !/^[1-9][0-9]{0,8}$/.test(fromRaw) || !/^[1-9][0-9]{0,8}$/.test(toRaw)) {
    throw new CliError("invalid_arg", "diff takes <slug> <from-version> <to-version>.");
  }
  const d = await (await connect(p)).diff(slug, Number(fromRaw), Number(toRaw));
  return emit(d, () => [
    ...d.added.map((e) => `+ ${e.path} (${e.size} B)`),
    ...d.removed.map((e) => `- ${e.path} (${e.size} B)`),
    ...d.modified.map((e) => `~ ${e.path} (${e.old_size ?? "?"} -> ${e.size} B)`),
    `unchanged: ${d.unchangedCount}`,
  ].join("\n") + "\n");
}

async function main(): Promise<void> {
  const parsed = parse(process.argv.slice(2));
  if (parsed.cmd === "version") return void process.stdout.write(VERSION + "\n");
  if (parsed.cmd === "help") {
    if (parsed.error && json) throw new CliError("invalid_arg", "Name a command.", { hint: "Run `htmlgate --help`." });
    (parsed.error ? process.stderr : process.stdout).write(HELP);
    if (parsed.error) process.exit(7);
    return;
  }
  setAgent(detectAgent(process.env));
  const p = paths(process.cwd(), process.env);
  const { cmd, args, values } = parsed;
  switch (cmd) {
    case "login": return login(p, args, values);
    case "logout": {
      maxArgs(args, 1);
      const origin = args[0] ? instanceOrigin(args[0]) : (await selectInstance(p, process.env)).api_url;
      const removed = await forget(p, origin);
      return emit({ removed, api_url: origin }, () => (removed ? `Signed out of ${origin}. The token still works until it is revoked.\n` : `Not signed in to ${origin}.\n`));
    }
    case "status": {
      maxArgs(args, 0);
      const c = await signedIn(p);
      await c.api.listShares({ pageSize: 1 });
      return emit({ api_url: c.api_url, instance_from: c.instanceFrom, token_from: c.tokenFrom },
        () => `Signed in to ${c.api_url} (Instance from ${c.instanceFrom}, token from ${c.tokenFrom}).\n`);
    }
    case "publish": return publish(p, args, values);
    case "update": return update(p, args, values);
    case "list": return listShares(p, args, values);
    case "settings": return runSettings(p, args, values);
    case "url": {
      maxArgs(args, 1);
      const d = await (await connect(p)).getShare(shareSlug(args));
      return emit({ url: d.url, slug: d.slug }, () => cell(d.url) + "\n");
    }
    case "delete": {
      maxArgs(args, 1);
      const slug = shareSlug(args);
      await (await connect(p)).remove(slug);
      return emit({ deleted: true, slug }, () => `deleted ${slug}\n`);
    }
    case "public":
    case "gate": {
      maxArgs(args, 1);
      const api = await connect(p);
      const slug = shareSlug(args);
      if (cmd === "public" && !json && process.stdin.isTTY && process.stderr.isTTY) process.stderr.write(PUBLIC_SCOPE + "\n");
      const d = await api.setPublic(slug, cmd === "public");
      return emit({ slug: d.slug, url: d.url, public: d.public }, () => `${d.public ? "public" : "gated"}: ${cell(d.url)}\n`);
    }
    case "clone": return runClone(p, args, values);
    case "diff": return runDiff(p, args);
    case "versions": {
      maxArgs(args, 1);
      const all = await (await connect(p)).versions(shareSlug(args));
      return emit(all, () => table(all.map((x) => [`v${x.n}`, x.kind, `${x.size} B`, minute(x.created_at), x.token.name ?? "-"]), ["VERSION", "KIND", "SIZE", "CREATED", "TOKEN"]));
    }
    case "tokens":
    case "token":
      return tokens(p, args, values);
  }
}

main().catch(die);
