// All storage. D1 holds metadata and the key of each body; R2 holds the bodies.
// Each change is one batch, which D1 runs as one transaction. D1 and R2 cannot commit together, so a body is uploaded under
// a key used once, reserved in `trash`, before the batch that points at it; a body that is dropped goes to `trash` in that
// same batch and is deleted from R2 later, with retries.
// A Version is a page (one HTML body), a site (one zip, its file index in `versions.files`) or a site_cas (an index of
// `blobs`: one object per distinct file, shared by all of the Author's Versions).
// A Share past its `expires_at` is missing to every read and write, and `expire` purges it.
import type { Claims, TokenRole, TokenScope } from "./capability.ts";
import type { Email } from "./email.ts";
import { randomHex, sha256Hex } from "./ids.ts";
import type { ShareSettings } from "./share-visibility.ts";
import { shareVisibility, type ShareScope, type ShareVisibility } from "./share-visibility.ts";
import { assign, every, join, raw, sql, type Sql } from "./sql.ts";
import type { TagFacet } from "./ui/types.ts";
import { decodeEntry, entryStream, type CasFileEntry, type SiteEntry } from "./zip.ts";

export const KEEP_VERSIONS = 20;
/** The most Shares, or bodies, that one step of the cleanup takes. */
export const CLEANUP_BATCH = 50;
const SWEEP_BATCH = 10;
const RESERVED_MS = 60 * 60 * 1000;
/** The least a Version counts against the cap: more than all the metadata a Share can hold. */
export const VERSION_FLOOR = 20 * 1024;

export type Kind = "page" | "site" | "site_cas";

/** What a request's token still allows, after its capability's own limits. */
export interface EffectiveToken extends TokenScope { id: string }
/** How a request names its token. A capability's limits are only claims until its signatures are checked. */
export type TokenLookup = { digest: string } | ({ id: string } & Claims);
type NewToken = Partial<Omit<TokenScope, "ownerTokenOnly">> & { publicKey?: string | null };

export interface TokenRow {
  id: string;
  author: string;
  name: string;
  role: TokenRole;
  expires_at: number | null;
  share_slug: string | null;
  max_expiry_days: number | null;
  allow_public_write: number;
  public_key: string | null;
  last_used_at: number | null;
}

export interface TokenListItem extends Omit<TokenRow, "author" | "public_key"> {
  attenuatable: boolean;
  created_at: number;
  revoked_at: number | null;
}
/** The same as SQLite has it: it knows no booleans. */
type ListedToken = Omit<TokenListItem, "attenuatable"> & { attenuatable: number };

/** A Share as a board shows it. */
export interface UiShare {
  slug: string;
  title: string;
  visibility: ShareVisibility;
  tags: Record<string, string>;
  latest_version: number;
  updated_at: number;
  changed_by_name: string | null;
  views_recent: number;
  views_total: number;
}

export interface ShareRow extends ShareScope {
  slug: string;
  title: string;
  description: string | null;
  tags: string;
  latest_version: number;
  created_at: number;
  updated_at: number;
  changed_by: string;
  changed_by_name: string | null;
  changed_at: number;
  expires_at: number | null;
}

export interface VersionRow {
  n: number;
  kind: Kind;
  body_key: string;
  files: string | null;
  size: number;
  created_at: number;
  token_id: string;
  provenance: string | null;
}

/** When a publish or a change ends its Share: `set` when the Publisher named the time, and never after `maxAt`. */
export interface Expiry { at: number | null; set: boolean; maxAt?: number }

/** What a publish puts in a Version: a body of its own, or an index of files that were uploaded before it. */
export interface Content { kind: Kind; files: string | null; casFiles?: CasFileEntry[]; size: number; body?: string | Uint8Array | ReadableStream }

type Fields = { title?: string; description?: string | null; tags?: string };
export interface Publish extends Content, Fields {
  author: string;
  slug: string;
  by: EffectiveToken;
  now: number;
  limit: number;
  expiry: Expiry;
  provenance?: string | null;
}
/** The Share as published; "full" when the cap leaves no room; "gone" when what it needed went while it ran. */
export type Published = ShareRow | "full" | "gone" | { missing: string[] };

/** A person who signed in, and whether they are on the Allowlist. Where a reader is null anyone may be asking, so only a Public Share answers. */
export interface ShareReader { email: Email; member: boolean }

/** Where a body is in R2: an object of its own, whose size is known when it may be empty, or a slice of a site's zip. */
export interface StoredBody { key: string; size?: number; entry?: SiteEntry }

type SettingsRow = ShareScope & { title: string; revision: string; recipient_emails: string; tags: string };
/** A Share's settings as they are now, with what the page that edits them shows beside them. */
export interface SettingsNow { title: string; settings: ShareSettings; revision: string; suggestedTags?: TagFacet[] }

/** The UTC day that is `offsetDays` from `ms`, as view counts are keyed. */
export const dayFrom = (ms: number, offsetDays: number) => new Date(ms + offsetDays * 86_400_000).toISOString().slice(0, 10);

// The pieces of the statements. `d` is a Share, `k` a token, `v` a Version or one of its files, `b` a blob.

const CLOCK = raw("CAST(unixepoch('subsec') * 1000 AS INTEGER)");
const NONCE = raw("lower(hex(randomblob(8)))");
const LIVE = sql`d.deleted_at IS NULL AND (d.expires_at IS NULL OR d.expires_at > ${CLOCK})`;
const VALID = sql`k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > ${CLOCK})`;
const CHANGED_BY = "(SELECT name FROM tokens WHERE id = changed_by)";
// No column has a prefix, because RETURNING knows no alias.
const SHARE = raw(`slug, title, description, tags, public, read_scope, latest_version, created_at, updated_at, changed_by, ${CHANGED_BY} AS changed_by_name, changed_at, expires_at`);
/** The settings as text. A save names the ones it was made to: no new Version or title comes between, and no change of them is missed. */
const HELD = raw("public || COALESCE(read_scope, '') || recipient_emails || tags");
const SETTINGS = sql`title, public, read_scope, recipient_emails, tags, ${HELD} AS revision`;
const VERSION = raw("v.n, v.kind, v.body_key, v.files, v.size, v.created_at, v.token_id, v.provenance");
const TOKEN = raw("id, author, name, role, expires_at, share_slug, max_expiry_days, allow_public_write, public_key, last_used_at");
const LISTED_TOKEN = raw("id, name, role, expires_at, share_slug, max_expiry_days, allow_public_write, public_key IS NOT NULL AS attenuatable, created_at, last_used_at, revoked_at");

const byAuthor = (author: string) => sql`d.author = ${author} AND ${LIVE}`;
const ours = (author: string, slug: string) => sql`d.slug = ${slug} AND ${byAuthor(author)}`;
const byKeyWhere = (author: string, key: string) => sql`WHERE ${byAuthor(author)} AND d.slug = (SELECT slug FROM share_keys WHERE author = ${author} AND publish_key = ${key})`;

const names = (t: TokenLookup) => "digest" in t
  ? sql`k.digest IN (${t.digest}, ${`scoped:${t.digest}`})`
  : sql`k.id = ${t.id} AND k.public_key IS NOT NULL`;

/** Whether the token a request names sees the Share. This runs before anything about the token is checked. */
const sees = (t: TokenLookup) => sql`EXISTS (SELECT 1 FROM tokens k WHERE ${every(
  names(t), VALID, raw("k.author = d.author"),
  raw("(k.role = 'full' OR (k.role = 'publisher' AND d.created_by_token_id = k.id) OR (k.role = 'slug_writer' AND d.slug = k.share_slug))"),
  "id" in t && t.ownOnly && raw("d.created_by_token_id = k.id"),
  "id" in t && t.slug !== null && sql`d.slug = ${t.slug}`,
)})`;

/** The Shares a token reaches: the ones it made, when it may touch no other, and the one it is pinned to. */
const reach = (by: EffectiveToken) => every(
  by.ownerTokenOnly && sql`d.created_by_token_id = ${by.id}`,
  (by.role === "slug_writer" || by.shareSlug !== null) && sql`d.slug = ${by.shareSlug}`,
);

/** A token is checked before its request's body is read, so each write checks again: revoking it, or its end, stops a write in flight. */
const alive = (by: EffectiveToken) => every(
  sql`EXISTS (SELECT 1 FROM tokens k WHERE k.id = ${by.id} AND ${VALID})`,
  by.expiresAt !== null && sql`${by.expiresAt} > ${CLOCK}`,
);

/** Whether a token may change the Share. One barred from Public Shares may still take one out of public view: `closes`. */
const may = (by: EffectiveToken, closes = false) => every(reach(by), alive(by), !by.allowPublicWrite && !closes && raw("d.public = 0"));

/** Whether a sign-in issued then still counts. Revoke-all ends the ones before it, and one with no usable time could not be compared with it. */
function signedIn(at: number): Sql {
  const issued = Number.isFinite(at) ? at : 0;
  return sql`(${issued} > 0 AND NOT EXISTS (SELECT 1 FROM revocations WHERE at >= ${issued}))`;
}
const ended = (at: number) => sql`SELECT 1 AS ended WHERE NOT ${signedIn(at)}`;

/** Whether a reader may open the Share. The check is in the statement that finds the body, so none is found for anyone else. */
const readableBy = (reader: ShareReader | null) => reader
  ? sql`((${Number(reader.member)} AND (d.author = ${reader.email} OR d.read_scope IS NULL))
      OR (d.read_scope = 'restricted' AND EXISTS (SELECT 1 FROM json_each(d.recipient_emails) WHERE value = ${reader.email})))`
  : raw("d.public = 1");

/** Notes that a token was used, once a minute at most. */
const touch = (which: Sql, now: number) => sql`UPDATE tokens AS k SET last_used_at = ${now} WHERE ${which} AND ${VALID} AND (k.last_used_at IS NULL OR k.last_used_at < ${now - 60_000})`;

/** `changed_at` only goes up, even where the clock does not. */
const changedBy = (who: string, now: number) => sql`changed_by = ${who}, changed_at = MAX(${now}, changed_at + 1)`;
/** A change of nothing is only asked about: it is not noted as a change. */
const change = (author: string, slug: string, who: string, now: number, allowed: Sql, set: Sql[]) => {
  const which = sql`WHERE ${ours(author, slug)} AND ${allowed}`, all = sql`${SHARE}, recipient_emails`;
  return set.length ? sql`UPDATE shares AS d SET ${join([...set, changedBy(who, now)], ", ")} ${which} RETURNING ${all}` : sql`SELECT ${all} FROM shares d ${which}`;
};

const fieldsSet = ({ title, description, tags }: Fields) => assign({ title, description, tags });

/** A time the Publisher named stays until it is changed; the Instance's own moves with each publish. A lowered maximum shortens both. */
function expirySet({ at, set, maxAt }: Expiry, publishing: boolean): Sql {
  if (set) return sql`expires_at = ${at}, expiry_set = 1`;
  const kept = maxAt === undefined ? raw("expires_at") : sql`MIN(COALESCE(expires_at, ${maxAt}), ${maxAt})`;
  return publishing ? sql`expires_at = CASE WHEN expiry_set = 0 THEN ${at} ELSE ${kept} END` : sql`expires_at = ${kept}`;
}

function settingsSet({ visibility, emails, tags }: Partial<ShareSettings>, now: number): Sql[] {
  const open = visibility === "public";
  // A Public Share keeps no list of readers.
  const clears = visibility === undefined ? raw("public") : sql`${Number(open)}`;
  return [
    ...assign({
      public: visibility && Number(open),
      read_scope: visibility && (visibility === "private" || visibility === "restricted" ? visibility : null),
      tags: tags && JSON.stringify(tags),
      updated_at: tags && now,
    }),
    ...(open || emails ? [sql`recipient_emails = IIF(${clears}, '[]', ${JSON.stringify(emails ?? [])})`] : []),
  ];
}

// The cap counts every Version, every body on its way in or out, and every file a Version holds.
const FLOOR = raw(String(VERSION_FLOOR));
/** As the index in migration 0014 has it. */
const COST = sql`MAX(size + LENGTH(CAST(COALESCE(files, '') AS BLOB)), ${FLOOR})`;
const costOf = (size: number, files: string | null) => Math.max(size + new TextEncoder().encode(files ?? "").length, VERSION_FLOOR);
const room = (cost: number | Sql, limit: number) => sql`(SELECT COALESCE(SUM(${COST}), 0) FROM versions) + (SELECT COALESCE(SUM(size), 0) FROM trash)
  + (SELECT COALESCE(SUM(size), 0) FROM blobs WHERE ref_count > 0) + ${cost} <= ${limit}`;

/** Puts objects in line to be deleted. A new nonce tells `emptyTrash` that a row it already read was written again. */
const toTrash = (objects: Sql) => sql`INSERT INTO trash (body_key, size, due_at, nonce) ${objects}
  ON CONFLICT (body_key) DO UPDATE SET due_at = excluded.due_at, size = MAX(trash.size, excluded.size), nonce = excluded.nonce`;
const reserved = (key: string) => sql`EXISTS (SELECT 1 FROM trash WHERE body_key = ${key} AND due_at > ${CLOCK})`;

/** A file stays while a Version holds it, or for an hour after its upload. */
const KEPT = sql`(b.ref_count > 0 OR EXISTS (SELECT 1 FROM trash WHERE body_key = b.r2_key AND due_at > ${CLOCK}))`;
/** Names what a limited token uploaded; null for a token that may use every file of its Author. */
const grantScope = (by: EffectiveToken) => by.role === "full" && by.shareSlug === null && !by.ownerTokenOnly ? null
  : `${by.id}:${by.role}:${by.ownerTokenOnly ? "own" : "any"}:${by.shareSlug ?? "*"}`;
/** Whether a token may put the file in a site. A limited one is told of no file but its own and those in the Shares it reaches. */
const usable = (author: string, by: EffectiveToken) => every(
  sql`b.author = ${author}`, KEPT,
  grantScope(by) !== null && sql`(EXISTS (SELECT 1 FROM blob_grants g WHERE g.author = b.author AND g.scope_key = ${grantScope(by)} AND g.sha256 = b.sha256)
    OR EXISTS (SELECT 1 FROM version_blobs v JOIN shares d ON d.slug = v.slug WHERE v.sha256 = b.sha256 AND ${byAuthor(author)} AND ${reach(by)}))`,
);

// `picked` and `gone` choose Versions by `v.slug` and `v.n`, which a Version's row and the rows of its files both have.
const filesOf = (picked: Sql) => sql`(author, sha256) IN (SELECT d.author, v.sha256 FROM version_blobs v JOIN shares d ON d.slug = v.slug WHERE ${picked})`;
const count = (picked: Sql, sign: "+" | "-") => sql`UPDATE blobs SET ref_count = ref_count ${raw(sign)} h.files
  FROM (SELECT d.author, v.sha256, COUNT(*) AS files FROM version_blobs v JOIN shares d ON d.slug = v.slug WHERE ${picked} GROUP BY d.author, v.sha256) h
  WHERE blobs.author = h.author AND blobs.sha256 = h.sha256`;

/** Makes new Versions hold the files their index names. */
const hold = (picked: Sql) => [
  sql`INSERT INTO version_blobs (slug, n, path, sha256, size, content_type)
    SELECT v.slug, v.n, f.key, b.sha256, b.size, f.value ->> 2 FROM versions v JOIN json_each(v.files) f JOIN blobs b ON b.r2_key = f.value ->> 0 WHERE ${picked}`,
  count(picked, "+"),
  sql`DELETE FROM trash WHERE body_key IN (SELECT r2_key FROM blobs WHERE ${filesOf(picked)})`,
];

/** Drops Versions. Their bodies, and the files no other Version holds, go to the trash. */
const release = (gone: Sql) => [
  toTrash(sql`SELECT v.body_key, MAX(v.size, ${FLOOR}), ${CLOCK}, ${NONCE} FROM versions v WHERE ${gone}`),
  count(gone, "-"),
  toTrash(sql`SELECT r2_key, size, ${CLOCK}, ${NONCE} FROM blobs WHERE ref_count = 0 AND ${filesOf(gone)}`),
  sql`DELETE FROM blobs WHERE ref_count = 0 AND ${filesOf(gone)}`,
  sql`DELETE FROM version_blobs AS v WHERE ${gone}`,
  sql`DELETE FROM versions AS v WHERE ${gone}`,
];

const revoke = (author: string, id: string, now: number, allowed: Sql) =>
  sql`UPDATE tokens SET revoked_at = ${now} WHERE id = ${id} AND author = ${author} AND revoked_at IS NULL AND ${allowed} RETURNING id`;

/** Whether the Share has the tag; any value of it when that is null. */
const tagged = ([key, value]: [string, string | null]) => value === null ? sql`d.tags -> ${`$."${key}"`} IS NOT NULL` : sql`d.tags ->> ${`$."${key}"`} = ${value}`;
const tagsInUse = (author: string) => sql`SELECT j.key, j.value, COUNT(*) AS count FROM shares d, json_each(d.tags) j
  WHERE ${byAuthor(author)} GROUP BY j.key, j.value ORDER BY count DESC, j.key, j.value LIMIT 200`;

/**
 * Whether one of the columns contains the text, in either case. SQLite folds the case of ASCII letters only, so the text's
 * other letters are folded one by one, on both sides alike: 18 of them, because D1 binds 100 values in a statement.
 */
function holds(text: string, ...columns: string[]): Sql {
  let wanted = text, held = raw(`LOWER(CONCAT_WS(CHAR(10), ${columns.join(", ")}))`);
  const letters = [...new Set(text.toLowerCase())].filter((letter) => letter.toUpperCase() !== letter && letter.toUpperCase() > "\x7f");
  for (const letter of letters.slice(0, 18)) {
    wanted = wanted.replaceAll(letter.toUpperCase(), letter);
    held = sql`REPLACE(${held}, ${letter.toUpperCase()}, ${letter})`;
  }
  return sql`INSTR(${held}, LOWER(${wanted})) > 0`;
}

const AUDIENCE = "CASE WHEN d.public = 1 THEN 3 WHEN d.read_scope IS NULL THEN 2 WHEN d.read_scope = 'restricted' THEN 1 ELSE 0 END";
const AUDIENCES: Record<ShareVisibility, number> = { public: 3, gated: 2, restricted: 1, private: 0 };
const STATE = `CASE WHEN k.revoked_at IS NOT NULL THEN 0 WHEN k.expires_at <= ${CLOCK.text} THEN 1 ELSE 2 END`;
const STATES = { active: 2, expired: 1, revoked: 0 };
export type TokenState = keyof typeof STATES;

// What a board sorts by, and what decides between equals before the slug or the id does.
type Order = [column: string, equals?: string];
const SHARE_ORDER = {
  updated_at: ["d.updated_at"],
  title: ["LOWER(d.title)"],
  latest_version: ["d.latest_version", "d.updated_at DESC, "],
  views_recent: ["views_recent", "d.updated_at DESC, "],
  views_total: ["views_total", "views_recent DESC, d.updated_at DESC, "],
  visibility: [AUDIENCE, "d.updated_at DESC, "],
} satisfies Record<string, Order>;
const TOKEN_ORDER = {
  created_at: ["k.created_at"],
  last_used_at: ["COALESCE(k.last_used_at, 0)", "k.created_at DESC, "],
  name: ["LOWER(k.name)"],
  status: [STATE, "k.created_at DESC, "],
} satisfies Record<string, Order>;

export type ShareOrder = keyof typeof SHARE_ORDER;
export type TokenOrder = keyof typeof TOKEN_ORDER;

interface PageQuery<S> { page: number; pageSize: number; q: string; sortBy: S; sortDir: "asc" | "desc" }
interface UiSharesQuery extends PageQuery<ShareOrder> {
  visibility: "all" | ShareVisibility;
  tags: [string, string | null][];
  sinceDay: string;
  withTags?: boolean;
  withTotalViews?: boolean;
}
interface UiTokensQuery extends PageQuery<TokenOrder> { status: "all" | TokenState }

const onPage = ({ page, pageSize }: { page: number; pageSize: number }) => sql`LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`;
const ordered = ([column, equals = ""]: Order, q: PageQuery<unknown>, last: string) => sql`ORDER BY ${raw(`${column} ${q.sortDir}, ${equals}${last}`)} ${onPage(q)}`;

const settingsOf = (row: Pick<SettingsRow, "public" | "read_scope" | "recipient_emails" | "tags">): ShareSettings =>
  ({ visibility: shareVisibility(row), emails: JSON.parse(row.recipient_emails) as string[], tags: JSON.parse(row.tags) as Record<string, string> });
const settingsRow = (author: string, slug: string) => sql`SELECT ${SETTINGS} FROM shares d WHERE ${ours(author, slug)}`;
const settingsNow = (row: SettingsRow): SettingsNow => ({ title: row.title, settings: settingsOf(row), revision: row.revision });

const listed = (tokens: ListedToken[]): TokenListItem[] => tokens.map((t) => ({ ...t, attenuatable: t.attenuatable === 1 }));

/** The tokens' board: how many there are and match, and one page of them. */
function tokensPage(author: string, q: UiTokensQuery): Sql[] {
  const text = q.q.trim();
  const asked = every(
    q.status !== "all" && sql`${raw(STATE)} = ${STATES[q.status]}`,
    text !== "" && sql`(${holds(text, "k.name", "k.id", "k.share_slug")})`,
  );
  return [
    sql`SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE ${asked}) AS filteredTotal FROM tokens k WHERE k.author = ${author}`,
    sql`SELECT ${LISTED_TOKEN} FROM tokens k WHERE k.author = ${author} AND ${asked} ${ordered(TOKEN_ORDER[q.sortBy], q, "k.id")}`,
  ];
}
type TokensPage = [{ total: number; filteredTotal: number }, ListedToken];
const uiTokens = ([[counts], tokens]: Rows<TokensPage>) => ({ ...counts!, tokens: listed(tokens) });
const NEWEST_TOKENS: UiTokensQuery = { page: 1, pageSize: 50, q: "", status: "all", sortBy: "created_at", sortDir: "desc" };

/** Where a site's file is, from its entry in the index. A folder's index names each type; the names in a zip only suggest one. */
function located(kind: Kind, key: string, path: string, entry: string): StoredBody & { contentType?: string } {
  if (kind === "site") return { key, entry: decodeEntry(path, entry) };
  const [object, size, contentType] = JSON.parse(entry) as [string, number, string];
  return { key: object, size, contentType };
}

const authorPrefixes = new Map<string, string>();

async function authorPrefix(author: string): Promise<string> {
  let prefix = authorPrefixes.get(author);
  if (!prefix) {
    prefix = (await sha256Hex(author)).slice(0, 16);
    if (authorPrefixes.size >= 64) authorPrefixes.delete(authorPrefixes.keys().next().value!);
    authorPrefixes.set(author, prefix);
  }
  return prefix;
}

type Rows<T extends unknown[]> = { [K in keyof T]: T[K][] };

export class Store {
  constructor(private readonly db: D1Database, private readonly bodies: R2Bucket) {}

  private prepare({ text, args }: Sql): D1PreparedStatement {
    return this.db.prepare(text).bind(...args);
  }

  private first<T = unknown>(statement: Sql): Promise<T | null> {
    return this.prepare(statement).first<T>();
  }

  private async all<T>(statement: Sql): Promise<T[]> {
    return (await this.prepare(statement).all<T>()).results;
  }

  /** Runs all of the statements in order, or none, and answers the rows of each. */
  private async batch<T extends unknown[]>(...statements: Sql[]): Promise<Rows<T>> {
    const results = await this.db.batch(statements.map((s) => this.prepare(s)));
    return results.map((r) => r.results) as Rows<T>;
  }

  // Tokens

  /** The token a request names, with what the request reads, in one round trip. */
  private async use<T extends unknown[]>(t: TokenLookup, now: number, ...reads: Sql[]): Promise<{ token: TokenRow | null; found: Rows<T> }> {
    const find = sql`SELECT ${TOKEN} FROM tokens k WHERE ${names(t)} AND ${VALID}`;
    const touches = "digest" in t ? [touch(names(t), now)] : [];
    try {
      const [tokens, ...rest] = await this.batch<[TokenRow, ...unknown[]]>(find, ...touches, ...reads);
      return { token: tokens[0] ?? null, found: rest.slice(touches.length) as Rows<T> };
    } catch (e) {
      // Whoever holds no valid token is told that, and not that a read failed.
      if (!(await this.first(find))) return { token: null, found: reads.map(() => []) as unknown[] as Rows<T> };
      throw e;
    }
  }

  async useToken(t: TokenLookup, now: number): Promise<TokenRow | null> {
    return (await this.use(t, now)).token;
  }

  async touchToken(id: string, now: number): Promise<void> {
    await this.prepare(touch(sql`k.id = ${id}`, now)).run();
  }

  async tokenLive(by: EffectiveToken): Promise<boolean> {
    return (await this.first(sql`SELECT 1 AS live WHERE ${alive(by)}`)) !== null;
  }

  async useTokenWithShare(t: TokenLookup, author: string, slug: string, now: number) {
    const { token, found: [shares] } = await this.use<[ShareRow]>(t, now, sql`SELECT ${SHARE} FROM shares d WHERE ${ours(author, slug)} AND ${sees(t)}`);
    return { token, share: shares[0] ?? null };
  }

  async useTokenWithShareByKey(t: TokenLookup, author: string, key: string, now: number) {
    type Row = ShareRow & { created_by_token_id: string | null };
    const { token, found: [shares] } = await this.use<[Row]>(t, now, sql`SELECT ${SHARE}, created_by_token_id FROM shares d ${byKeyWhere(author, key)}
      AND EXISTS (SELECT 1 FROM tokens k WHERE ${names(t)} AND ${VALID} AND k.author = d.author)`);
    return { token, share: shares[0] ?? null };
  }

  async useTokenWithVersionFiles(t: TokenLookup, author: string, slug: string, a: number, b: number, now: number) {
    const files = (n: number) => sql`SELECT path, sha256, size, content_type FROM version_blobs WHERE slug = ${slug} AND n = ${n} ORDER BY path`;
    type File = { path: string; sha256: string; size: number; content_type: string };
    const { token, found: [versions, before, after] } = await this.use<[{ n: number; kind: Kind }, File, File]>(t, now,
      sql`SELECT v.n, v.kind FROM shares d JOIN versions v ON v.slug = d.slug WHERE ${ours(author, slug)} AND ${sees(t)} AND v.n IN (${a}, ${b})`,
      files(a), files(b));
    const found = ![a, b].every((n) => versions.some((v) => v.n === n))
      ? null
      : versions.every((v) => v.kind === "site_cas") ? { before, after } : "not-cas" as const;
    return { token, files: found };
  }

  async useTokenWithSettings(t: TokenLookup, author: string, slug: string, now: number) {
    const { token, found: [rows] } = await this.use<[SettingsRow]>(t, now, sql`SELECT ${SETTINGS} FROM shares d WHERE ${ours(author, slug)} AND ${sees(t)}`);
    return { token, settings: rows[0] ? settingsOf(rows[0]) : null };
  }

  async useTokenWithShares(t: TokenLookup, author: string, q: { tags: [string, string][]; public?: boolean; sort: "updated_at" | "created_at"; page: number; pageSize: number }, now: number) {
    const asked = every(byAuthor(author), sees(t), q.public !== undefined && sql`d.public = ${Number(q.public)}`, ...q.tags.map(tagged));
    const { token, found: [counts, shares] } = await this.use<[{ total: number }, ShareRow]>(t, now,
      sql`SELECT COUNT(*) AS total FROM shares d WHERE ${asked}`,
      sql`SELECT ${SHARE} FROM shares d WHERE ${asked} ORDER BY d.${raw(q.sort)} DESC, d.slug ${onPage(q)}`);
    return { token, total: counts[0]?.total ?? 0, shares };
  }

  async useTokenWithTokens(t: TokenLookup, author: string, now: number) {
    const { token, found: [tokens] } = await this.use<[ListedToken]>(t, now, sql`SELECT ${LISTED_TOKEN} FROM tokens WHERE author = ${author} ORDER BY created_at DESC, id`);
    return { token, tokens: listed(tokens) };
  }

  /** The kept Versions of a Share, newest first. A Share always has one, so none means no such Share. */
  async useTokenWithVersions(t: TokenLookup, author: string, slug: string, now: number) {
    type Row = Pick<VersionRow, "n" | "kind" | "size" | "created_at" | "token_id"> & { token_name: string | null };
    const { token, found: [versions] } = await this.use<[Row]>(t, now, sql`
      SELECT v.n, v.kind, v.size, v.created_at, v.token_id, (SELECT name FROM tokens WHERE id = v.token_id) AS token_name
      FROM shares d JOIN versions v ON v.slug = d.slug WHERE ${ours(author, slug)} AND ${sees(t)} ORDER BY v.n DESC`);
    return { token, versions };
  }

  async useTokenWithVersion(t: TokenLookup, author: string, slug: string, n: number, now: number) {
    const { token, found: [rows] } = await this.use<[VersionRow | (Omit<VersionRow, "n"> & { n: null })]>(t, now, sql`
      SELECT ${VERSION} FROM shares d LEFT JOIN versions v ON v.slug = d.slug AND v.n = ${n} WHERE ${ours(author, slug)} AND ${sees(t)}`);
    const version = rows[0];
    return { token, shareFound: version !== undefined, version: version && version.n !== null ? version : null };
  }

  /** The board with the new token first, or null when the sign-in that asked for it no longer counts, not even for a request it sent before. */
  async createToken(id: string, author: string, name: string, digest: string, now: number, signedInAt: number, limits: NewToken = {}, board = NEWEST_TOKENS) {
    const { role = "full", expiresAt = null, shareSlug = null, maxExpiryDays = null, allowPublicWrite = role === "full", publicKey = null } = limits;
    // A release before 0.6.0 knows no limits and looks for the bare digest, so that there a limited token is no token.
    const limited = publicKey === null && (role !== "full" || expiresAt !== null || maxExpiryDays !== null || !allowPublicWrite);
    const [created, ...page] = await this.batch<[unknown, ...TokensPage]>(
      sql`INSERT INTO tokens (id, author, name, digest, created_at, role, expires_at, share_slug, max_expiry_days, allow_public_write, public_key)
        SELECT ${id}, ${author}, ${name}, ${limited ? `scoped:${digest}` : digest}, ${now}, ${role}, ${expiresAt}, ${role === "slug_writer" ? shareSlug : null}, ${maxExpiryDays}, ${Number(allowPublicWrite)}, ${publicKey}
        WHERE ${signedIn(signedInAt)} RETURNING id`,
      ...tokensPage(author, board),
    );
    return created.length ? uiTokens(page) : null;
  }

  async revokeToken(author: string, id: string, by: EffectiveToken, now: number): Promise<boolean> {
    return (await this.first(revoke(author, id, now, alive(by)))) !== null;
  }

  async revokeTokenFromSignIn(author: string, id: string, now: number, signedInAt: number): Promise<"revoked" | "not-found" | "stale-sign-in"> {
    const [revoked, stale] = await this.batch(revoke(author, id, now, signedIn(signedInAt)), ended(signedInAt));
    return stale!.length ? "stale-sign-in" : revoked!.length ? "revoked" : "not-found";
  }

  // Reading a Share

  async share(author: string, slug: string, by: EffectiveToken): Promise<ShareRow | null> {
    return this.first(sql`SELECT ${SHARE} FROM shares d WHERE ${ours(author, slug)} AND ${reach(by)}`);
  }

  /** The live Share a publish key names; "forbidden" when this token does not reach it. */
  async shareByKey(author: string, key: string, by: EffectiveToken): Promise<ShareRow | "forbidden" | null> {
    const share = await this.first<ShareRow & { reached: number }>(sql`SELECT ${SHARE}, ${reach(by)} AS reached FROM shares d
      ${byKeyWhere(author, key)}`);
    return share && (share.reached ? share : "forbidden");
  }

  /** One Share with one of its Versions (the latest when no number is given) in a single read. */
  async shareWithVersion(author: string, slug: string, n: number | null, by: EffectiveToken) {
    type Row = Pick<ShareRow, "title" | "description" | "tags"> & { v_n: number | null } & Omit<VersionRow, "n">;
    const row = await this.first<Row>(sql`SELECT d.title, d.description, d.tags, v.n AS v_n, v.kind, v.body_key, v.files, v.size, v.created_at, v.token_id, v.provenance
      FROM shares d LEFT JOIN versions v ON v.slug = d.slug AND v.n = COALESCE(${n}, d.latest_version) WHERE ${ours(author, slug)} AND ${reach(by)}`);
    if (!row) return { share: null, version: null };
    return {
      share: { title: row.title, description: row.description, tags: row.tags },
      version: row.v_n === null ? null : { n: row.v_n, kind: row.kind, body_key: row.body_key, files: row.files, size: row.size, created_at: row.created_at, token_id: row.token_id, provenance: row.provenance },
    };
  }

  /** What a Share's page needs: the Share, and the Versions that are kept, newest first. */
  async viewableWithVersions(author: string, slug: string, reader: ShareReader | null) {
    type Row = Pick<ShareRow, "slug" | "title" | "description" | "public" | "read_scope" | "latest_version" | "updated_at" | "expires_at"> & { n: number; kind: Kind; key: string };
    const rows = await this.all<Row>(sql`
      SELECT d.slug, d.title, d.description, d.public, d.read_scope, d.latest_version, d.updated_at, d.expires_at, v.n, v.kind, v.body_key AS key
      FROM shares d JOIN versions v ON v.slug = d.slug WHERE ${ours(author, slug)} AND ${readableBy(reader)} ORDER BY v.n DESC`);
    return rows[0] ? { share: rows[0], versions: rows } : null;
  }

  /** One Version, the latest when no number is given, and where its HTML is. */
  async viewableVersion(author: string, slug: string, n: number | null, reader: ShareReader | null): Promise<{ n: number; kind: Kind; at: StoredBody } | null> {
    const row = await this.first<{ n: number; kind: Kind; body_key: string; entry: string | null }>(sql`
      SELECT v.n, v.kind, v.body_key, v.files ->> '$."index.html"' AS entry
      FROM shares d JOIN versions v ON v.slug = d.slug AND v.n = COALESCE(${n}, d.latest_version) WHERE ${ours(author, slug)} AND ${readableBy(reader)}`);
    return row && { n: row.n, kind: row.kind, at: row.entry === null ? { key: row.body_key } : located(row.kind, row.body_key, "index.html", row.entry) };
  }

  async siteFile(author: string, slug: string, n: number, path: string, reader: ShareReader | null) {
    const zipEntry = path.includes('"')
      ? sql`(SELECT f.value FROM json_each(v.files) f WHERE f.key = ${path})`
      : sql`v.files ->> ${`$."${path}"`}`;
    const row = await this.first<{ kind: Kind; body_key: string; cas_key: string | null; cas_size: number | null; cas_type: string | null; zip_entry: string | null }>(sql`
      SELECT v.kind, v.body_key, b.r2_key AS cas_key, vb.size AS cas_size, vb.content_type AS cas_type,
        CASE WHEN v.kind = 'site' THEN ${zipEntry} END AS zip_entry
      FROM shares d JOIN versions v ON v.slug = d.slug AND v.n = ${n}
      LEFT JOIN version_blobs vb ON v.kind = 'site_cas' AND vb.slug = d.slug AND vb.n = v.n AND vb.path = ${path}
      LEFT JOIN blobs b ON b.author = d.author AND b.sha256 = vb.sha256
      WHERE ${ours(author, slug)} AND ${readableBy(reader)}`);
    if (!row) return null;
    if (row.kind === "site_cas") return row.cas_key === null ? null : { key: row.cas_key, size: row.cas_size!, contentType: row.cas_type! };
    return row.kind === "site" && row.zip_entry !== null ? located("site", row.body_key, path, row.zip_entry) : null;
  }

  private async object(key: string, options?: { range: { offset: number; length: number } }): Promise<R2ObjectBody | null> {
    const object = await this.bodies.get(key, options);
    if (!object) console.error("missing body", key, "R2 has no such object, so its reader gets a 404.");
    return object;
  }

  async body(key: string): Promise<string | null> {
    return (await this.object(key))?.text() ?? null;
  }

  async siteBytes({ key, size, entry }: StoredBody): Promise<ReadableStream<Uint8Array> | null> {
    // An empty file has no bytes to read, and R2 has no zero-length range.
    if ((entry ? entry.csize : size) === 0) return new Blob([]).stream();
    if (!entry) return (await this.object(key))?.body ?? null;
    const object = await this.object(key, { range: { offset: entry.offset, length: entry.csize } });
    return object && entryStream(object.body, entry);
  }

  async countView(slug: string, day: string): Promise<void> {
    await this.prepare(sql`INSERT INTO share_views (slug, day, views) SELECT d.slug, ${day}, 1 FROM shares d WHERE d.slug = ${slug} AND ${LIVE}
      ON CONFLICT (slug, day) DO UPDATE SET views = views + 1`).run();
  }

  // Publishing

  /** Puts an object in R2 when the ledger has room for it. Its reservation is a row in `trash` due in an hour, so an upload nothing claims goes away. */
  private async upload(key: string, body: NonNullable<Content["body"]>, contentType: string, cost: number, limit: number, by: EffectiveToken): Promise<boolean> {
    const row = await this.first(sql`INSERT INTO trash (body_key, size, due_at, nonce) SELECT ${key}, ${cost}, ${CLOCK} + ${RESERVED_MS}, ${NONCE}
      WHERE ${room(cost, limit)} AND ${alive(by)} RETURNING body_key`);
    if (!row) return false;
    try {
      await this.bodies.put(key, body, { httpMetadata: { contentType } });
    } catch (e) {
      await this.dueNow(key, cost);
      throw e;
    }
    return true;
  }

  private async dueNow(key: string, cost: number): Promise<void> {
    await this.prepare(toTrash(sql`VALUES (${key}, ${cost}, ${CLOCK}, ${NONCE})`)).run();
  }

  private async fullOrGone(cost: number, limit: number): Promise<"full" | "gone"> {
    return (await this.first(sql`SELECT 1 AS room WHERE ${room(cost, limit)}`)) ? "gone" : "full";
  }

  /**
   * Writes a Version and its Share, or neither. `target` names the Version, and no row when the publish may not happen.
   * The other statements only act once that Version is there, which `wrote` says.
   */
  private async publish(p: Publish, target: Sql, share: (wrote: Sql) => Sql, after: (wrote: Sql) => Sql[]): Promise<Published> {
    const { kind, files, casFiles, size, body, by, limit } = p;
    const key = `${body === undefined ? "cas" : "bodies"}/${p.slug}/${randomHex(16)}`;
    const wrote = sql`EXISTS (SELECT 1 FROM versions WHERE body_key = ${key})`;
    if (casFiles) {
      const manifest = JSON.stringify(casFiles.map((f) => [f.path, f.sha256, f.size, f.contentType]));
      const [, [published]] = await this.batch<[unknown, ShareRow]>(
        sql`WITH resolved AS (
            SELECT json_group_object(f.value ->> 0, json_array(b.r2_key, b.size, f.value ->> 3)) AS files_json
            FROM json_each(${manifest}) f
            JOIN blobs b ON b.sha256 = f.value ->> 1 AND ${usable(p.author, by)} AND b.size = CAST(f.value ->> 2 AS INTEGER)
            HAVING COUNT(*) = ${casFiles.length}
          )
          INSERT INTO versions (slug, n, body_key, size, created_at, token_id, kind, files, provenance)
          SELECT t.slug, t.n, ${key}, 0, ${p.now}, ${by.id}, 'site_cas', r.files_json, ${p.provenance ?? null}
          FROM (${target}) t JOIN resolved r
          WHERE ${room(raw(`MAX(LENGTH(CAST(r.files_json AS BLOB)), ${VERSION_FLOOR})`), limit)}`,
        share(wrote),
        ...hold(sql`(v.slug, v.n) IN (SELECT slug, n FROM versions WHERE body_key = ${key})`),
        ...after(wrote),
      );
      if (published) return published;
      const index = await this.folderIndex(p.author, casFiles, by);
      if ("missing" in index) return index;
      return this.fullOrGone(costOf(0, index.files), limit);
    }
    const cost = costOf(size, files);
    if (body !== undefined && !(await this.upload(key, body, kind === "site" ? "application/zip" : "text/html; charset=utf-8", cost, limit, by))) return this.fullOrGone(cost, limit);
    const ready = body !== undefined ? reserved(key) : sql`${room(cost, limit)} AND NOT EXISTS (
      SELECT 1 FROM json_each(${files}) f WHERE NOT EXISTS (SELECT 1 FROM blobs b WHERE b.r2_key = f.value ->> 0 AND ${usable(p.author, by)}))`;
    const [, [published]] = await this.batch<[unknown, ShareRow]>(
      sql`INSERT INTO versions (slug, n, body_key, size, created_at, token_id, kind, files, provenance)
        SELECT t.slug, t.n, ${key}, ${size}, ${p.now}, ${by.id}, ${kind}, ${files}, ${p.provenance ?? null} FROM (${target}) t WHERE ${ready}`,
      share(wrote),
      ...(body !== undefined ? [sql`DELETE FROM trash WHERE body_key = ${key} AND ${wrote}`] : hold(sql`(v.slug, v.n) IN (SELECT slug, n FROM versions WHERE body_key = ${key})`)),
      ...after(wrote),
    );
    if (published) return published;
    if (body === undefined) return this.fullOrGone(cost, limit);
    await this.dueNow(key, cost);
    return "gone";
  }

  /** A new Share. A publish key names one live Share at a time. */
  async createShare(p: Publish & { title: string; readScope?: "private" | null; key?: string }): Promise<Published> {
    const { slug, author, by, now, expiry, key } = p;
    const taken = key !== undefined && sql`NOT EXISTS (SELECT 1 FROM share_keys s JOIN shares d ON d.slug = s.slug WHERE s.author = ${author} AND s.publish_key = ${key} AND ${LIVE})`;
    return this.publish(p,
      sql`SELECT ${slug} AS slug, 1 AS n WHERE ${every(alive(by), taken)}`,
      (wrote) => sql`INSERT INTO shares (slug, author, title, description, tags, public, read_scope, latest_version, created_at, updated_at, changed_by, changed_at, expires_at, expiry_set, created_by_token_id)
        SELECT ${slug}, ${author}, ${p.title}, ${p.description ?? null}, ${p.tags ?? "{}"}, 0, ${p.readScope ?? null}, 1, ${now}, ${now}, ${by.id}, ${now}, ${expiry.at}, ${Number(expiry.set)}, ${by.id}
        WHERE ${wrote} RETURNING ${SHARE}`,
      (wrote) => key === undefined ? [] : [sql`INSERT INTO share_keys (author, publish_key, slug, updated_at) SELECT ${author}, ${key}, ${slug}, ${now} WHERE ${wrote}
        ON CONFLICT (author, publish_key) DO UPDATE SET slug = excluded.slug, updated_at = excluded.updated_at`],
    );
  }

  /** A new Version of a Share, only of the one numbered `expected` when that is given. The oldest Versions beyond the window go. */
  async addVersion(p: Publish & { expected?: number }): Promise<Published> {
    const { author, slug, by, now, expected } = p;
    return this.publish(p,
      sql`SELECT d.slug, d.latest_version + 1 AS n FROM shares d WHERE ${every(ours(author, slug), may(by), expected !== undefined && sql`d.latest_version = ${expected}`)}`,
      (wrote) => sql`UPDATE shares SET ${join([raw("latest_version = latest_version + 1"), ...fieldsSet(p), expirySet(p.expiry, true), sql`updated_at = ${now}`, changedBy(by.id, now)], ", ")}
        WHERE slug = ${slug} AND ${wrote} RETURNING ${SHARE}`,
      (wrote) => release(sql`v.slug = ${slug} AND v.n <= (SELECT latest_version FROM shares WHERE slug = ${slug}) - ${KEEP_VERSIONS} AND ${wrote}`),
    );
  }

  /** Where each of these files is, of those the token may put in a site. */
  private async held(author: string, hashes: string[], by: EffectiveToken) {
    const blobs = await this.all<{ sha256: string; r2_key: string; size: number }>(sql`
      SELECT b.sha256, b.r2_key, b.size FROM blobs b WHERE b.sha256 IN (SELECT value FROM json_each(${JSON.stringify(hashes)})) AND ${usable(author, by)}`);
    return new Map(blobs.map((b) => [b.sha256, b]));
  }

  /** The files that must be uploaded before a folder with them is published. */
  async missingBlobs(author: string, hashes: string[], by: EffectiveToken): Promise<string[]> {
    const held = await this.held(author, hashes, by);
    return [...new Set(hashes)].filter((sha256) => !held.has(sha256));
  }

  /** A folder's index, or the files it lacks. */
  async folderIndex(author: string, files: CasFileEntry[], by: EffectiveToken): Promise<{ files: string } | { missing: string[] }> {
    const held = await this.held(author, files.map((f) => f.sha256), by);
    const missing = files.filter((f) => held.get(f.sha256)?.size !== f.size);
    if (missing.length) return { missing: [...new Set(missing.map((f) => f.sha256))] };
    return { files: JSON.stringify(Object.fromEntries(files.map((f) => [f.path, [held.get(f.sha256)!.r2_key, f.size, f.contentType]]))) };
  }

  /** Keeps a file for an hour, for a publish to put in a site. */
  async putBlob(author: string, sha256: string, bytes: Uint8Array, limit: number, by: EffectiveToken): Promise<"created" | "exists" | "full" | "gone"> {
    const now = Date.now();
    const size = bytes.byteLength;
    const scope = grantScope(by);
    const find = sql`FROM blobs b WHERE b.author = ${author} AND b.sha256 = ${sha256} AND ${KEPT} AND ${alive(by)}`;
    const look = [
      sql`SELECT b.r2_key ${find}`,
      ...(scope === null ? [] : [sql`INSERT OR IGNORE INTO blob_grants (author, scope_key, sha256, created_at) SELECT b.author, ${scope}, b.sha256, ${now} ${find} RETURNING 1`]),
    ];
    const key = `blobs/${await authorPrefix(author)}/${sha256}/${randomHex(8)}`;
    const reserve = sql`INSERT INTO trash (body_key, size, due_at, nonce) SELECT ${key}, ${size}, ${CLOCK} + ${RESERVED_MS}, ${NONCE}
      WHERE NOT EXISTS (SELECT 1 FROM blobs b WHERE b.author = ${author} AND b.sha256 = ${sha256} AND ${KEPT}) AND ${room(size, limit)} AND ${alive(by)} RETURNING body_key`;
    // A limited token's first upload is "created" whatever the Author has: that is not for it to know.
    const begin = await this.batch(...look, reserve);
    const kept = begin[0]![0];
    const first = scope === null ? undefined : begin[1];
    if (kept) return first?.length ? "created" : "exists";
    if (!begin[look.length]![0]) return this.fullOrGone(size, limit);

    try {
      await this.bodies.put(key, bytes, { httpMetadata: { contentType: "application/octet-stream" } });
    } catch (e) {
      await this.dueNow(key, size);
      throw e;
    }
    const [, [winner], granted] = await this.batch<[unknown, { r2_key: string }, unknown?]>(
      sql`INSERT INTO blobs AS b (author, sha256, r2_key, size, ref_count, created_at) SELECT ${author}, ${sha256}, ${key}, ${size}, 0, ${now} WHERE ${reserved(key)} AND ${alive(by)}
        ON CONFLICT (author, sha256) DO UPDATE SET r2_key = excluded.r2_key, size = excluded.size, created_at = excluded.created_at WHERE NOT ${KEPT}`,
      ...look,
    );
    const won = winner?.r2_key === key;
    if (!won) await this.dueNow(key, size);
    return !winner ? "gone" : won || granted?.length ? "created" : "exists";
  }

  // Changing a Share

  async updateFields(author: string, slug: string, fields: Fields & { expiry: Expiry }, by: EffectiveToken, now: number): Promise<ShareRow | null> {
    return this.first(change(author, slug, by.id, now, may(by), [...fieldsSet(fields), expirySet(fields.expiry, false), sql`updated_at = ${now}`]));
  }

  /** Opens a Share to anyone, or closes it. */
  async setPublic(author: string, slug: string, open: boolean, by: EffectiveToken, now: number): Promise<ShareRow | null> {
    return this.first(change(author, slug, by.id, now, may(by, !open), open ? settingsSet({ visibility: "public" }, now) : [raw("public = 0")]));
  }

  async updateSettings(author: string, slug: string, settings: Partial<ShareSettings>, by: EffectiveToken, now: number): Promise<ShareSettings | null> {
    const closes = settings.visibility !== undefined && settings.visibility !== "public";
    const row = await this.first<SettingsRow>(change(author, slug, by.id, now, may(by, closes), settingsSet(settings, now)));
    return row && settingsOf(row);
  }

  /** The Author's own change, made to the settings they saw. */
  async saveSettings(author: string, slug: string, settings: Partial<ShareSettings>, now: number, signedInAt: number, revision: string): Promise<{ status: "saved" | "conflict" } & SettingsNow | { status: "stale" } | { status: "missing" }> {
    const [saved, stale, [current]] = await this.batch<[unknown, unknown, SettingsRow]>(
      // A token's id is hex, so "author" is none.
      change(author, slug, "author", now, every(signedIn(signedInAt), sql`${HELD} = ${revision}`), settingsSet(settings, now)),
      ended(signedInAt),
      settingsRow(author, slug),
    );
    // This comes before a conflict or a missing Share, so that a revoked session learns nothing about one.
    if (stale.length) return { status: "stale" };
    if (!current) return { status: "missing" };
    const found = settingsNow(current), { visibility, emails, tags } = settings;
    // Sent twice, by a double click or because its answer was lost, a save finds all that it asks for there already.
    const there = JSON.stringify(found.settings) === JSON.stringify({ visibility, emails: visibility === "public" ? [] : emails, tags });
    return { status: saved.length || there ? "saved" : "conflict", ...found };
  }

  async settings(author: string, slug: string): Promise<SettingsNow | null> {
    const [[row], suggestedTags] = await this.batch<[SettingsRow, TagFacet]>(settingsRow(author, slug), tagsInUse(author));
    return row ? { ...settingsNow(row), suggestedTags } : null;
  }

  async deleteShare(author: string, slug: string, by: EffectiveToken, now: number): Promise<boolean> {
    return (await this.first(change(author, slug, by.id, now, may(by, true), [sql`deleted_at = ${now}`]))) !== null;
  }

  // The Author's boards

  async uiSharesPage(author: string, q: UiSharesQuery) {
    const text = q.q.trim();
    const withTags = q.withTags ?? true;
    const withTotalViews = (q.withTotalViews ?? true) || q.sortBy === "views_total";
    const asked = every(
      q.visibility !== "all" && sql`${raw(AUDIENCE)} = ${AUDIENCES[q.visibility]}`,
      ...q.tags.map(tagged),
      text !== "" && sql`(${holds(text, "d.title", "d.slug", CHANGED_BY)} OR EXISTS (SELECT 1 FROM json_each(d.tags) j WHERE ${holds(text, "j.key", "j.value")}))`,
    );
    type Row = Omit<UiShare, "visibility" | "tags"> & ShareScope & { tags: string };
    const totalViews = withTotalViews ? raw("COALESCE((SELECT SUM(views) FROM share_views WHERE slug = d.slug), 0)") : raw("0");
    const [[counts], shares, allTags = []] = await this.batch<[{ total: number; publicTotal: number; filteredTotal: number }, Row, TagFacet?]>(
      sql`SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE d.public = 1) AS publicTotal, COUNT(*) FILTER (WHERE ${asked}) AS filteredTotal FROM shares d WHERE ${byAuthor(author)}`,
      sql`SELECT slug, title, tags, public, read_scope, latest_version, updated_at, ${raw(CHANGED_BY)} AS changed_by_name,
          ${totalViews} AS views_total,
          COALESCE((SELECT SUM(views) FROM share_views WHERE slug = d.slug AND day >= ${q.sinceDay}), 0) AS views_recent
        FROM shares d WHERE ${byAuthor(author)} AND ${asked} ${ordered(SHARE_ORDER[q.sortBy], q, "d.slug")}`,
      ...(withTags ? [tagsInUse(author)] : []),
    );
    return {
      ...counts!, allTags: allTags as TagFacet[],
      shares: shares.map(({ public: isPublic, read_scope, tags, ...share }): UiShare =>
        ({ ...share, visibility: shareVisibility({ public: isPublic, read_scope }), tags: JSON.parse(tags) as Record<string, string> })),
    };
  }

  async uiTokensPage(author: string, q: UiTokensQuery) {
    return uiTokens(await this.batch<TokensPage>(...tokensPage(author, q)));
  }

  // Erasing and cleanup

  /** The title of the Share an erase names, null when there is none, and whether the sign-in that asks still counts. */
  async eraseTarget(author: string, slug: string, signedInAt: number): Promise<{ stale: boolean; title: string | null }> {
    const [stale, [share]] = await this.batch<[unknown, { title: string }]>(ended(signedInAt), sql`SELECT title FROM shares WHERE slug = ${slug} AND author = ${author}`);
    return { stale: stale.length > 0, title: share?.title ?? null };
  }

  /** Removes every row of a Share. `erase_sweeps` keeps its slug until `eraseBodies` has deleted what it had in R2. */
  async eraseShare(author: string, slug: string, signedInAt: number): Promise<"erased" | "not-found" | "stale-sign-in"> {
    const own = sql`SELECT d.slug FROM shares d WHERE d.slug = ${slug} AND d.author = ${author} AND ${signedIn(signedInAt)}`;
    // An Instance older than R2 bodies still has its first HTML in this table, until its Operator drops it.
    const old = await this.first(sql`SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'versions_d1_legacy'`);
    const results = await this.batch(
      ...release(sql`v.slug IN (${own})`),
      ...["share_keys", "share_views", ...(old ? ["versions_d1_legacy"] : [])].map((table) => sql`DELETE FROM ${raw(table)} WHERE slug IN (${own})`),
      sql`INSERT INTO erase_sweeps (slug, due_at) SELECT slug, ${CLOCK} FROM (${own}) WHERE 1 ON CONFLICT (slug) DO UPDATE SET due_at = excluded.due_at`,
      sql`DELETE FROM shares WHERE slug IN (${own}) RETURNING slug`,
      ended(signedInAt),
    );
    return results.at(-2)!.length ? "erased" : results.at(-1)!.length ? "stale-sign-in" : "not-found";
  }

  /** Deletes every body an erased Share has in R2, also one that no row names. */
  async eraseBodies(slug: string): Promise<void> {
    const deleted: string[] = [];
    for (let more = true; more;) {
      const { objects, truncated } = await this.bodies.list({ prefix: `bodies/${slug}/` });
      const keys = objects.map((o) => o.key);
      if (keys.length) await this.bodies.delete(keys);
      deleted.push(...keys);
      more = truncated;
    }
    await this.batch(
      sql`DELETE FROM trash WHERE body_key IN (SELECT value FROM json_each(${JSON.stringify(deleted)}))`,
      sql`DELETE FROM erase_sweeps WHERE slug = ${slug}`,
    );
  }

  async drainEraseSweeps(): Promise<number> {
    const due = await this.all<{ slug: string }>(sql`SELECT slug FROM erase_sweeps WHERE due_at <= ${CLOCK} ORDER BY due_at LIMIT ${SWEEP_BATCH}`);
    const failures: unknown[] = [];
    for (const { slug } of due) {
      try {
        await this.eraseBodies(slug);
      } catch (e) {
        failures.push(e);
        console.error("erase sweep", slug, e, "The hourly cleanup tries again.");
        // Behind the others, so that one that keeps failing does not hold them up.
        await this.prepare(sql`UPDATE erase_sweeps SET due_at = ${CLOCK} + 300000 WHERE slug = ${slug}`).run().catch(() => {});
      }
    }
    if (failures.length && failures.length === due.length) throw failures[0];
    return due.length - failures.length;
  }

  /** Purges the Shares past their time, a batch at most, and answers their slugs. Each keeps its row, so that no other Share gets its address. */
  async expire(now: number): Promise<string[]> {
    const due = sql`SELECT slug FROM shares WHERE expires_at <= ${now} ORDER BY expires_at, slug LIMIT ${CLEANUP_BATCH}`;
    const results = await this.batch(
      ...release(sql`v.slug IN (${due})`),
      ...["share_keys", "share_views"].map((table) => sql`DELETE FROM ${raw(table)} WHERE slug IN (${due})`),
      sql`UPDATE shares SET deleted_at = COALESCE(deleted_at, expires_at), expires_at = NULL, title = '', description = NULL, tags = '{}', recipient_emails = '[]', read_scope = NULL
        WHERE slug IN (${due}) RETURNING slug`,
    );
    return (results.at(-1) as { slug: string }[]).map((d) => d.slug);
  }

  /** Deletes the bodies that are due, a batch at most, and answers how many. */
  async emptyTrash(): Promise<number> {
    const due = await this.all<{ body_key: string; nonce: string }>(sql`SELECT body_key, nonce FROM trash WHERE due_at <= ${CLOCK} ORDER BY due_at LIMIT ${CLEANUP_BATCH}`);
    if (!due.length) return 0;
    await this.bodies.delete(due.map((t) => t.body_key));
    const rows = JSON.stringify(due.map((t) => [t.body_key, t.nonce]));
    await this.batch(
      sql`DELETE FROM trash WHERE (body_key, nonce) IN (SELECT value ->> 0, value ->> 1 FROM json_each(${rows}))`,
      ...(due.some((t) => t.body_key.startsWith("blobs/")) ? [
        sql`DELETE FROM blobs WHERE ref_count = 0 AND r2_key IN (SELECT value ->> 0 FROM json_each(${rows}))`,
        raw("DELETE FROM blob_grants WHERE NOT EXISTS (SELECT 1 FROM blobs b WHERE b.author = blob_grants.author AND b.sha256 = blob_grants.sha256)"),
      ] : []),
    );
    return due.length;
  }
}
