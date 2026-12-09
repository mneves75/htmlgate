// All storage. D1 holds metadata and the key of each body; R2 holds the bodies (issue #14, revised).
// Every D1 change is one batch, which D1 runs as one transaction. D1 and R2 cannot commit together, so:
// a body is uploaded under a key used once, before the batch that points at it; a body that leaves the
// window is queued in `trash` by that same batch and deleted from R2 afterwards, with retries.
// A Version is a page (one HTML body) or a site (one zip, its file index in `versions.files`, plan 009).
// A Share past its `expires_at` is missing to every read and write, and `expire` purges it (plan 008).
import { randomHex } from "./ids";
import type { ShareSettings } from "./share-settings";
import { shareVisibility, type ShareScope } from "./share-visibility";
import { decodeEntry, entryStream, listIndex, type SiteEntry } from "./zip";
import { decideEraseShareOutcome, decideShareSettingsOutcome } from "./state-machines";

export const KEEP_VERSIONS = 20;
export const ERASE_SWEEP_BATCH = 10;

export interface TokenRow {
  id: string;
  author: string;
  name: string;
}

export interface ShareRow extends ShareScope {
  slug: string;
  author: string;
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

export interface VersionMetaRow {
  n: number;
  kind: Kind;
  body_key: string;
  files: string | null;
  size: number;
  created_at: number;
  token_id: string;
}

export type Kind = "page" | "site";

export interface Expiry {
  at: number | null;
  set: boolean;
  maxAt?: number;
}

export type Body = { body: string; kind: "page"; files: null } | { body: Uint8Array; kind: "site"; files: string };

type RecentShareRow = ShareScope & { slug: string; title: string; tags: string; latest_version: number; created_at: number; updated_at: number; expires_at: number | null; changed_by_name: string | null; total: number; public_total: number; views_total: number; views_recent: number };

export interface TagFacet {
  key: string;
  value: string;
  count: number;
}

export interface UiShareItem extends ShareScope {
  slug: string;
  title: string;
  tags: Record<string, string>;
  latest_version: number;
  created_at: number;
  updated_at: number;
  expires_at: number | null;
  changed_by_name: string | null;
  views_recent: number;
  views_total: number;
}

export type UiShareSortBy = "updated_at" | "created_at" | "title" | "latest_version" | "views_recent" | "views_total" | "visibility";

export interface UiSharesQuery {
  page: number;
  pageSize: number;
  q: string;
  visibility: "all" | "private" | "restricted" | "gated" | "public";
  tags: [string, string | null][];
  sortBy: UiShareSortBy;
  sortDir: "asc" | "desc";
  sinceDay: string;
}

export interface UiTokenItem {
  id: string;
  name: string;
  created_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
}

export type UiTokenSortBy = "created_at" | "last_used_at" | "name" | "status";

export interface UiTokensQuery {
  page: number;
  pageSize: number;
  q: string;
  status: "all" | "active" | "revoked";
  sortBy: UiTokenSortBy;
  sortDir: "asc" | "desc";
}

type SettingsAuthority = { kind: "token"; id: string } | { kind: "author"; issuedAt: number };
type SettingsRow = ShareScope & { recipient_emails: string; tags: string };
type SettingsRevRow = SettingsRow & { changed_at: number };
type SettingsMetaRow = SettingsRevRow & { title: string };
export type ShareReader = { email: string; member: boolean };

const SETTINGS_COLUMNS = "public, read_scope, recipient_emails, tags";

function settingsFromRow(row: SettingsRow): ShareSettings {
  return {
    visibility: shareVisibility(row),
    emails: JSON.parse(row.recipient_emails) as string[],
    tags: JSON.parse(row.tags) as Record<string, string>,
  };
}

// Evaluate recipient access in the same D1 statement that selects the content pointer.
const READER = `AND (
  (? AND (? = d.author OR d.read_scope IS NULL))
  OR (d.read_scope = 'restricted' AND EXISTS (
    SELECT 1 FROM json_each(d.recipient_emails) WHERE value = ?
  ))
)`;
const readerArgs = (reader: ShareReader | undefined) => [reader?.member ? 1 : 0, reader?.email ?? "", reader?.email ?? ""];

const SHARE_COLUMNS = `d.slug, d.author, d.title, d.description, d.tags, d.public, d.read_scope, d.latest_version,
  d.created_at, d.updated_at, d.changed_by, t.name AS changed_by_name, d.changed_at, d.expires_at`;
const SHARE_RETURNING = `slug, author, title, description, tags, public, read_scope, latest_version,
  created_at, updated_at, changed_by, changed_at, expires_at`;

const RESERVATION_TTL_MS = 60 * 60 * 1000;
const CLOCK = "CAST(unixepoch('subsec') * 1000 AS INTEGER)";
export const VERSION_FLOOR = 20 * 1024;
const COST = `MAX(size + LENGTH(CAST(COALESCE(files, '') AS BLOB)), ${VERSION_FLOOR})`;
const costOf = (size: number, files: string | null) => Math.max(size + new TextEncoder().encode(files ?? "").length, VERSION_FLOOR);
const ROOM = `(SELECT COALESCE(SUM(${COST}), 0) FROM versions) + (SELECT COALESCE(SUM(MAX(size, ${VERSION_FLOOR})), 0) FROM trash) + ? <= ?`;
const TRASH_NONCE = "lower(hex(randomblob(8)))";
const WROTE = "EXISTS (SELECT 1 FROM versions WHERE body_key = ?)";
const RESERVED = `EXISTS (SELECT 1 FROM trash WHERE body_key = ? AND due_at > ${CLOCK})`;
// A token is checked before its request's body is read, so every write it authorizes re-checks at commit that the
// token is still live: revocation also stops a write still in flight.
const LIVE_TOKEN = "EXISTS (SELECT 1 FROM tokens WHERE id = ? AND revoked_at IS NULL)";
const AUTH_DIGEST = "EXISTS (SELECT 1 FROM tokens WHERE digest = ? AND author = ? AND revoked_at IS NULL)";
// revoke-all records its time on D1's clock before it revokes the tokens; a sign-in issued at or before it mints nothing.
const NOT_REVOKED_SINCE = "NOT EXISTS (SELECT 1 FROM revocations WHERE at >= ?)";
const FIELDS = "title = COALESCE(?, title), description = CASE WHEN ? = 1 THEN ? ELSE description END, tags = COALESCE(?, tags)";
const EXPIRY = "expires_at = CASE WHEN ? = 1 THEN ? WHEN expiry_set = 0 THEN ? WHEN ? IS NOT NULL AND (expires_at IS NULL OR expires_at > ?) THEN ? ELSE expires_at END, expiry_set = MAX(expiry_set, ?)";
const expiryArgs = (e: Expiry) => [e.set ? 1 : 0, e.at, e.at, e.maxAt ?? null, e.maxAt ?? null, e.maxAt ?? null, e.set ? 1 : 0];
type ShareFields = { title?: string; description?: string | null; tags?: string; expiresAt?: number | null; maxExpiryAt?: number };
const live = (a = "") => `${a}deleted_at IS NULL AND (${a}expires_at IS NULL OR ${a}expires_at > ${CLOCK})`;
const MAX_PAGE = 1_000_000_000;
function paginationBounds(page: number, pageSize: number, maxPageSize: number): { limit: number; offset: number } {
  const safePage = Number.isFinite(page) ? Math.min(MAX_PAGE, Math.max(1, Math.trunc(page))) : 1;
  const safeSize = Number.isFinite(pageSize) ? Math.min(maxPageSize, Math.max(1, Math.trunc(pageSize))) : maxPageSize;
  return { limit: safeSize, offset: (safePage - 1) * safeSize };
}
// Bounds a cleanup run, and keeps one ledger statement within D1's 100 bound parameters.
export const CLEANUP_BATCH = 50;

export type Written = "written" | "full" | "gone";

export class Store {
  private knownLegacy?: boolean;
  constructor(private db: D1Database, private bodies: R2Bucket) {}

  private async putBody(slug: string, b: Body, cost: number, limit: number): Promise<string | null> {
    const key = `bodies/${slug}/${randomHex(16)}`;
    const reserved = await this.db.prepare(`INSERT INTO trash (body_key, size, due_at, nonce) SELECT ?, ?, ${CLOCK} + ?, ${TRASH_NONCE} WHERE ${ROOM}`)
      .bind(key, cost, RESERVATION_TTL_MS, cost, limit).run();
    if (!reserved.meta.changes) return null;
    try {
      await this.bodies.put(key, b.body, { httpMetadata: { contentType: b.kind === "site" ? "application/zip" : "text/html; charset=utf-8" } });
    } catch (e) {
      await this.dueNow(key, cost);
      throw e;
    }
    return key;
  }

  private async dueNow(key: string, size: number): Promise<void> {
    await this.db.prepare(`INSERT INTO trash (body_key, size, due_at, nonce) VALUES (?, ?, ${CLOCK}, ${TRASH_NONCE}) ON CONFLICT (body_key) DO UPDATE SET due_at = CASE WHEN trash.due_at <= excluded.due_at THEN MAX(trash.due_at + 1, excluded.due_at) ELSE excluded.due_at END, size = MAX(trash.size, excluded.size), nonce = excluded.nonce`)
      .bind(key, Math.max(size, VERSION_FLOOR)).run();
  }

  private async commit(key: string, cost: number, statements: D1PreparedStatement[], out?: { results?: D1Result[] }): Promise<boolean> {
    const claim = this.db.prepare(`DELETE FROM trash WHERE body_key = ? AND ${WROTE}`).bind(key, key);
    const results = await this.db.batch([...statements, claim]);
    const inserted = results[0]?.meta.changes ?? 0;
    if (out) out.results = results;
    if (inserted === 0) await this.dueNow(key, cost);
    return inserted > 0;
  }

  async emptyTrash(): Promise<number> {
    const rows = (await this.db.prepare(`SELECT body_key, due_at, nonce FROM trash WHERE due_at <= ${CLOCK} ORDER BY due_at LIMIT ?`).bind(CLEANUP_BATCH)
      .all<{ body_key: string; due_at: number; nonce: string }>()).results;
    if (rows.length === 0) return 0;
    await this.bodies.delete(rows.map((r) => r.body_key));
    // Bijective 2-param CAS (due_at integer + ':' + hex nonce) checks both fields across all 50 rows within D1's 100-param ceiling.
    await this.db.prepare(`DELETE FROM trash WHERE (body_key, CAST(due_at AS TEXT) || ':' || nonce) IN (VALUES ${rows.map(() => "(?, ?)").join(", ")})`)
      .bind(...rows.flatMap((r) => [r.body_key, `${r.due_at}:${r.nonce}`])).run();
    return rows.length;
  }

  async body(key: string): Promise<string | null> {
    const obj = await this.bodies.get(key);
    return obj ? obj.text() : null;
  }

  async bodyStream(key: string): Promise<ReadableStream<Uint8Array> | null> {
    return (await this.bodies.get(key))?.body ?? null;
  }

  async expire(now: number): Promise<number> {
    const due = "SELECT slug FROM shares WHERE expires_at <= ? AND slug IN (SELECT slug FROM versions) ORDER BY expires_at, slug LIMIT ?";
    const results = await this.db.batch([
      this.db.prepare(`INSERT INTO trash (body_key, size, due_at, nonce) SELECT body_key, MAX(size, ${VERSION_FLOOR}), ?, ${TRASH_NONCE} FROM versions WHERE slug IN (${due}) ON CONFLICT (body_key) DO NOTHING`).bind(now, now, CLEANUP_BATCH),
      this.db.prepare(`UPDATE shares SET deleted_at = COALESCE(deleted_at, expires_at), title = '', description = NULL, tags = '{}', recipient_emails = '[]', read_scope = NULL WHERE slug IN (${due})`).bind(now, CLEANUP_BATCH),
      this.db.prepare(`DELETE FROM share_views WHERE slug IN (${due})`).bind(now, CLEANUP_BATCH),
      this.db.prepare(`DELETE FROM versions WHERE slug IN (${due})`).bind(now, CLEANUP_BATCH),
      this.db.prepare("UPDATE shares SET deleted_at = COALESCE(deleted_at, expires_at), expires_at = NULL, title = '', description = NULL, tags = '{}', recipient_emails = '[]', read_scope = NULL WHERE slug IN (SELECT slug FROM shares WHERE expires_at <= ? AND slug NOT IN (SELECT slug FROM versions) ORDER BY expires_at, slug LIMIT ?)").bind(now, CLEANUP_BATCH),
    ]);
    return Math.max(results[1]?.meta.changes ?? 0, results[4]?.meta.changes ?? 0);
  }

  async useToken(digest: string, now: number): Promise<TokenRow | null> {
    return (await this.useTokenBatch(digest, now, [])).token;
  }

  private async useTokenBatch(digest: string, now: number, extra: D1PreparedStatement[]): Promise<{ token: TokenRow | null; extra: D1Result[] }> {
    const find = this.db.prepare("SELECT id, author, name FROM tokens WHERE digest = ? AND revoked_at IS NULL").bind(digest);
    try {
      const results = await this.db.batch([
        find,
        this.db
          .prepare("UPDATE tokens SET last_used_at = ? WHERE digest = ? AND (last_used_at IS NULL OR last_used_at < ?) AND revoked_at IS NULL")
          .bind(now, digest, now - 60_000),
        ...extra,
      ]);
      return { token: (results[0]?.results[0] as TokenRow | undefined) ?? null, extra: results.slice(2) };
    } catch (e) {
      if ((await find.first<TokenRow>()) === null) return { token: null, extra: [] };
      throw e;
    }
  }

  async useTokenWithShare(digest: string, author: string, slug: string, now: number): Promise<{ token: TokenRow | null; share: ShareRow | null }> {
    const { token, extra } = await this.useTokenBatch(digest, now, [
      this.db.prepare(`SELECT ${SHARE_COLUMNS} FROM shares d LEFT JOIN tokens t ON t.id = d.changed_by
        WHERE d.slug = ? AND d.author = ? AND ${live("d.")} AND ${AUTH_DIGEST}`)
        .bind(slug, author, digest, author),
    ]);
    return { token, share: (extra[0]?.results[0] as ShareRow | undefined) ?? null };
  }

  async useTokenWithSettings(digest: string, author: string, slug: string, now: number) {
    const { token, extra } = await this.useTokenBatch(digest, now, [
      this.db.prepare(`SELECT ${SETTINGS_COLUMNS} FROM shares d
        WHERE d.slug = ? AND d.author = ? AND ${live("d.")} AND ${AUTH_DIGEST}`)
        .bind(slug, author, digest, author),
    ]);
    const row = extra[0]?.results[0] as SettingsRow | undefined;
    return { token, settings: row ? settingsFromRow(row) : null };
  }

  async useTokenWithShares(digest: string, author: string, q: { tags: [string, string][]; public?: boolean; sort: "updated_at" | "created_at"; page: number; pageSize: number }, now: number) {
    const { w, args } = this.listWhere(author, q);
    const { limit, offset } = paginationBounds(q.page, q.pageSize, 200);
    const { token, extra } = await this.useTokenBatch(digest, now, [
      this.db.prepare(`SELECT COUNT(*) AS n FROM shares d WHERE ${w} AND ${AUTH_DIGEST}`).bind(...args, digest, author),
      this.db
        .prepare(`SELECT ${SHARE_COLUMNS} FROM shares d LEFT JOIN tokens t ON t.id = d.changed_by
          WHERE ${w} AND ${AUTH_DIGEST} ORDER BY d.${q.sort} DESC, d.slug LIMIT ? OFFSET ?`)
        .bind(...args, digest, author, limit, offset),
    ]);
    return {
      token,
      total: (extra[0]?.results[0] as { n: number } | undefined)?.n ?? 0,
      rows: (extra[1]?.results ?? []) as ShareRow[],
    };
  }

  async useTokenWithTokens(digest: string, author: string, now: number) {
    const { token, extra } = await this.useTokenBatch(digest, now, [
      this.db
        .prepare(`SELECT id, name, created_at, last_used_at, revoked_at FROM tokens WHERE author = ? AND ${AUTH_DIGEST} ORDER BY created_at DESC, id`)
        .bind(author, digest, author),
    ]);
    return {
      token,
      tokens: (extra[0]?.results ?? []) as { id: string; name: string; created_at: number; last_used_at: number | null; revoked_at: number | null }[],
    };
  }

  async useTokenWithVersions(digest: string, author: string, slug: string, now: number) {
    const { token, extra } = await this.useTokenBatch(digest, now, [
      this.db.prepare(`SELECT ${SHARE_COLUMNS} FROM shares d LEFT JOIN tokens t ON t.id = d.changed_by
        WHERE d.slug = ? AND d.author = ? AND ${live("d.")} AND ${AUTH_DIGEST}`)
        .bind(slug, author, digest, author),
      this.db
        .prepare(`SELECT v.n, v.kind, v.size, v.created_at, v.token_id, t.name AS token_name
          FROM versions v JOIN shares d ON d.slug = v.slug LEFT JOIN tokens t ON t.id = v.token_id
          WHERE v.slug = ? AND d.author = ? AND ${live("d.")} AND ${AUTH_DIGEST} ORDER BY v.n DESC`)
        .bind(slug, author, digest, author),
    ]);
    return {
      token,
      share: (extra[0]?.results[0] as ShareRow | undefined) ?? null,
      versions: (extra[1]?.results ?? []) as { n: number; kind: Kind; size: number; created_at: number; token_id: string; token_name: string | null }[],
    };
  }

  async useTokenWithVersionMeta(digest: string, author: string, slug: string, n: number, now: number, includeFiles = true): Promise<{
    token: TokenRow | null;
    shareFound: boolean;
    version: VersionMetaRow | null;
  }> {
    const { token, extra } = await this.useTokenBatch(digest, now, [
      this.db
        .prepare(`SELECT d.slug AS share_slug, v.n, v.kind, v.body_key, ${includeFiles ? "v.files" : "NULL AS files"}, v.size, v.created_at, v.token_id
          FROM shares d LEFT JOIN versions v ON v.slug = d.slug AND v.n = ?
          WHERE d.slug = ? AND d.author = ? AND ${live("d.")} AND ${AUTH_DIGEST}`)
        .bind(n, slug, author, digest, author),
    ]);
    const row = extra[0]?.results[0] as ({ share_slug: string; n: number | null } & Omit<VersionMetaRow, "n">) | undefined;
    if (!row) return { token, shareFound: false, version: null };
    if (row.n === null) return { token, shareFound: true, version: null };
    return {
      token,
      shareFound: true,
      version: { n: row.n, kind: row.kind, body_key: row.body_key, files: row.files, size: row.size, created_at: row.created_at, token_id: row.token_id },
    };
  }

  async isSignInStale(signedInAt: number): Promise<boolean> {
    if (!Number.isFinite(signedInAt) || signedInAt <= 0) return true;
    return (await this.db.prepare("SELECT 1 AS r FROM revocations WHERE at >= ?").bind(signedInAt).first()) !== null;
  }

  async tokenLive(id: string): Promise<boolean> {
    return (await this.db.prepare("SELECT 1 AS n FROM tokens WHERE id = ? AND revoked_at IS NULL").bind(id).first()) !== null;
  }

  /**
   * Inserts a token for a sign-in issued at `signedInAt` (ms), or returns false when revoke-all ran at or after it
   * (migrations/0009_revocations.sql): a session revoke-all ended cannot mint a token, even from a request it started earlier.
   * A sign-in with no issue time (0) never mints one: no revocation could be compared with it.
   */
  async createToken(
    id: string,
    author: string,
    name: string,
    digest: string,
    now: number,
    signedInAt: number,
    out?: { tokens?: { id: string; name: string; created_at: number; last_used_at: number | null; revoked_at: number | null }[] },
  ): Promise<boolean> {
    if (!Number.isFinite(signedInAt)) return false;
    if (signedInAt <= 0) return false;
    const insert = this.db
      .prepare(`INSERT INTO tokens (id, author, name, digest, created_at) SELECT ?, ?, ?, ?, ? WHERE ${NOT_REVOKED_SINCE}`)
      .bind(id, author, name, digest, now, signedInAt);
    if (!out) return (await insert.run()).meta.changes === 1;
    const results = await this.db.batch([
      insert,
      this.db.prepare("SELECT id, name, created_at, last_used_at, revoked_at FROM tokens WHERE author = ? ORDER BY created_at DESC, id").bind(author),
    ]);
    out.tokens = (results[1]?.results ?? []) as NonNullable<typeof out.tokens>;
    return results[0]?.meta.changes === 1;
  }

  async listTokens(author: string) {
    const r = await this.db
      .prepare("SELECT id, name, created_at, last_used_at, revoked_at FROM tokens WHERE author = ? ORDER BY created_at DESC, id")
      .bind(author)
      .all<{ id: string; name: string; created_at: number; last_used_at: number | null; revoked_at: number | null }>();
    return r.results;
  }

  /** `by` is the token that asked, when a token asked rather than the Author's signed-in page. */
  async revokeToken(author: string, id: string, now: number, by: string | null = null, signedInAt?: number): Promise<boolean> {
    if (by === null && signedInAt !== undefined) {
      if (!Number.isFinite(signedInAt) || !(signedInAt > 0)) return false;
      const r = await this.db
        .prepare(`UPDATE tokens SET revoked_at = ? WHERE id = ? AND author = ? AND revoked_at IS NULL AND ${NOT_REVOKED_SINCE}`)
        .bind(now, id, author, signedInAt)
        .run();
      return r.meta.changes > 0;
    }
    const r = await this.db
      .prepare(`UPDATE tokens SET revoked_at = ? WHERE id = ? AND author = ? AND revoked_at IS NULL AND (? IS NULL OR ${LIVE_TOKEN})`)
      .bind(now, id, author, by, by)
      .run();
    return r.meta.changes > 0;
  }

  async revokeTokenFromSignIn(author: string, id: string, now: number, signedInAt: number): Promise<"revoked" | "not-found" | "stale-sign-in"> {
    if (!Number.isFinite(signedInAt) || !(signedInAt > 0)) return "stale-sign-in";
    const results = await this.db.batch([
      this.db
        .prepare(`UPDATE tokens SET revoked_at = ? WHERE id = ? AND author = ? AND revoked_at IS NULL AND ${NOT_REVOKED_SINCE}`)
        .bind(now, id, author, signedInAt),
      this.db.prepare("SELECT 1 AS r FROM revocations WHERE at >= ?").bind(signedInAt),
    ]);
    if ((results[1]?.results?.length ?? 0) > 0) return "stale-sign-in";
    return (results[0]?.meta.changes ?? 0) > 0 ? "revoked" : "not-found";
  }

  async countView(slug: string, day: string): Promise<void> {
    await this.db
      .prepare(`INSERT INTO share_views (slug, day, views) SELECT ?1, ?2, 1
        WHERE EXISTS (SELECT 1 FROM shares WHERE slug = ?1 AND ${live()})
        ON CONFLICT (slug, day) DO UPDATE SET views = views + 1`)
      .bind(slug, day)
      .run();
  }

  async share(author: string, slug: string): Promise<ShareRow | null> {
    return this.db
      .prepare(`SELECT ${SHARE_COLUMNS} FROM shares d LEFT JOIN tokens t ON t.id = d.changed_by
        WHERE d.slug = ? AND d.author = ? AND ${live("d.")}`)
      .bind(slug, author)
      .first<ShareRow>();
  }

  async createShare(input: Body & {
    slug: string; author: string; title: string; description: string | null; tags: string;
    size: number; tokenId: string; now: number; limit: number; expiry: Expiry; readScope?: "private" | null;
  }): Promise<Written> {
    const { slug, author, title, description, tags, size, tokenId, now, limit, expiry, readScope = null } = input;
    const cost = costOf(size, input.files);
    const key = await this.putBody(slug, input, cost, limit);
    if (key === null) return "full";
    const written = await this.commit(key, cost, [
      this.db.prepare(`INSERT INTO versions (slug, n, body_key, size, created_at, token_id, kind, files) SELECT ?, 1, ?, ?, ?, ?, ?, ? WHERE ${RESERVED} AND ${LIVE_TOKEN}`)
        .bind(slug, key, size, now, tokenId, input.kind, input.files, key, tokenId),
      this.db.prepare(`INSERT INTO shares (slug, author, title, description, tags, public, read_scope, latest_version,
          created_at, updated_at, changed_by, changed_at, expires_at, expiry_set) SELECT ?, ?, ?, ?, ?, 0, ?, 1, ?, ?, ?, ?, ?, ? WHERE ${WROTE}`)
        .bind(slug, author, title, description, tags, readScope, now, now, tokenId, now, expiry.at, expiry.set ? 1 : 0, key),
    ]);
    return written ? "written" : "gone";
  }

  async addVersion(input: Body & {
    author: string; slug: string; title?: string; description?: string | null; tags?: string;
    size: number; tokenId: string; now: number; limit: number; expiry: Expiry; out?: { share?: ShareRow };
  }): Promise<Written> {
    const { author, slug, title, description, tags, size, tokenId, now, limit, expiry, out } = input;
    const pruned = `slug = ? AND n <= (SELECT latest_version FROM shares WHERE slug = ?) - ${KEEP_VERSIONS}`;
    const cost = costOf(size, input.files);
    const key = await this.putBody(slug, input, cost, limit);
    if (key === null) return "full";
    const batchOut: { results?: D1Result[] } = {};
    const stmts: D1PreparedStatement[] = [
      this.db.prepare(`INSERT INTO versions (slug, n, body_key, size, created_at, token_id, kind, files)
          SELECT slug, latest_version + 1, ?, ?, ?, ?, ?, ? FROM shares WHERE slug = ? AND author = ? AND ${live()} AND ${RESERVED} AND ${LIVE_TOKEN}`)
        .bind(key, size, now, tokenId, input.kind, input.files, slug, author, key, tokenId),
      this.db.prepare(`UPDATE shares SET latest_version = latest_version + 1, ${FIELDS}, ${EXPIRY},
          updated_at = ?, changed_by = ?, changed_at = MAX(?, changed_at + 1) WHERE slug = ? AND author = ? AND ${WROTE}`)
        .bind(title ?? null, description !== undefined ? 1 : 0, description ?? null, tags ?? null, ...expiryArgs(expiry), now, tokenId, now, slug, author, key),
      this.db.prepare(`INSERT INTO trash (body_key, size, due_at, nonce) SELECT body_key, MAX(size, ${VERSION_FLOOR}), ?, ${TRASH_NONCE} FROM versions WHERE ${pruned} AND ${WROTE} ON CONFLICT (body_key) DO NOTHING`)
        .bind(now, slug, slug, key),
      this.db.prepare(`DELETE FROM versions WHERE ${pruned} AND ${WROTE}`).bind(slug, slug, key),
    ];
    if (out) {
      stmts.push(
        this.db.prepare(`SELECT ${SHARE_COLUMNS} FROM shares d LEFT JOIN tokens t ON t.id = d.changed_by WHERE d.slug = ? AND d.author = ? AND ${WROTE}`)
          .bind(slug, author, key),
      );
    }
    const written = await this.commit(key, cost, stmts, out ? batchOut : undefined);
    if (written && out) out.share = batchOut.results?.[4]?.results[0] as ShareRow | undefined;
    return written ? "written" : "gone";
  }

  async updateFields(author: string, slug: string, fields: ShareFields, tokenId: string, now: number, out?: { share?: ShareRow; tokenName?: string }): Promise<boolean> {
    const { title, description, tags, expiresAt, maxExpiryAt } = fields;
    const set = expiresAt !== undefined ? 1 : 0;
    const cap = maxExpiryAt ?? null;
    const r = await this.db
      .prepare(`UPDATE shares SET ${FIELDS}, expires_at = CASE WHEN ? = 1 THEN ? WHEN ? IS NOT NULL AND (expires_at IS NULL OR expires_at > ?) THEN ? ELSE expires_at END, expiry_set = MAX(expiry_set, ?),
        updated_at = ?, changed_by = ?, changed_at = MAX(?, changed_at + 1) WHERE slug = ? AND author = ? AND ${live()} AND ${LIVE_TOKEN} RETURNING ${SHARE_RETURNING}`)
      .bind(title ?? null, description !== undefined ? 1 : 0, description ?? null, tags ?? null,
        set, expiresAt ?? null, cap, cap, cap, set, now, tokenId, now, slug, author, tokenId)
      .run<Omit<ShareRow, "changed_by_name">>();
    const row = r.results[0];
    if (!row) return false;
    if (out) out.share = { ...row, changed_by_name: out.tokenName ?? null };
    return true;
  }

  async setPublic(author: string, slug: string, value: boolean, tokenId: string, now: number, out?: { share?: ShareRow; tokenName?: string }): Promise<boolean> {
    const r = await this.db
      .prepare(`UPDATE shares SET public = ?1, read_scope = CASE WHEN ?1 THEN NULL ELSE read_scope END,
        recipient_emails = CASE WHEN ?1 THEN '[]' ELSE recipient_emails END, changed_by = ?, changed_at = MAX(?, changed_at + 1)
        WHERE slug = ? AND author = ? AND ${live()} AND ${LIVE_TOKEN} RETURNING ${SHARE_RETURNING}`)
      .bind(value ? 1 : 0, tokenId, now, slug, author, tokenId)
      .run<Omit<ShareRow, "changed_by_name">>();
    const row = r.results[0];
    if (!row) return false;
    if (out) out.share = { ...row, changed_by_name: out.tokenName ?? null };
    return true;
  }

  async getSettings(author: string, slug: string): Promise<ShareSettings | null> {
    const row = await this.db.prepare(`SELECT ${SETTINGS_COLUMNS} FROM shares WHERE author = ? AND slug = ? AND ${live()}`)
      .bind(author, slug).first<SettingsRow>();
    return row ? settingsFromRow(row) : null;
  }

  private tagFacetsStatement(author: string) {
    return this.db
      .prepare(`SELECT j.key AS key, CAST(j.value AS TEXT) AS value, COUNT(*) AS count
        FROM shares d, json_each(d.tags) j
        WHERE d.author = ? AND ${live("d.")}
        GROUP BY j.key, CAST(j.value AS TEXT)
        ORDER BY count DESC, j.key ASC, value ASC
        LIMIT 200`)
      .bind(author);
  }

  async getSettingsWithMeta(author: string, slug: string): Promise<{ title: string; settings: ShareSettings; suggestedTags: TagFacet[]; revision: string } | null> {
    const results = await this.db.batch([
      this.db.prepare(`SELECT title, changed_at, ${SETTINGS_COLUMNS} FROM shares WHERE author = ? AND slug = ? AND ${live()}`).bind(author, slug),
      this.tagFacetsStatement(author),
    ]);
    const row = (results[0]?.results?.[0] ?? null) as SettingsMetaRow | null;
    if (!row) return null;
    const suggestedTags = ((results[1]?.results ?? []) as TagFacet[]).map((t) => ({ key: String(t.key), value: String(t.value), count: Number(t.count) }));
    return { title: row.title, settings: settingsFromRow(row), suggestedTags, revision: String(row.changed_at) };
  }

  private updateSettingsStatement(
    author: string,
    slug: string,
    settings: Partial<ShareSettings>,
    authority: SettingsAuthority,
    now: number,
    expectedRevision?: number,
  ) {
    const fence = authority.kind === "token" ? LIVE_TOKEN : NOT_REVOKED_SINCE;
    // Token IDs are hex. The Author's marker cannot match one in the display-name join.
    const changedBy = authority.kind === "token" ? authority.id : "author";
    const scope = settings.visibility === "private" || settings.visibility === "restricted" ? settings.visibility : null;
    const revClause = expectedRevision !== undefined ? " AND changed_at = ?" : "";
    const args: (string | number | null)[] = [
      settings.visibility === undefined ? null : Number(settings.visibility === "public"),
      Number(settings.visibility !== undefined),
      scope,
      settings.emails ? JSON.stringify(settings.emails) : null,
      settings.tags ? JSON.stringify(settings.tags) : null,
      changedBy,
      now,
      Number(settings.tags !== undefined),
      now,
      slug,
      author,
      authority.kind === "token" ? authority.id : authority.issuedAt,
      ...(expectedRevision !== undefined ? [expectedRevision] : []),
    ];
    return this.db.prepare(`UPDATE shares
      SET public = COALESCE(?1, public), read_scope = CASE WHEN ? THEN ? ELSE read_scope END,
        recipient_emails = CASE WHEN COALESCE(?1, public) THEN '[]' ELSE COALESCE(?, recipient_emails) END,
        tags = COALESCE(?, shares.tags),
        changed_by = ?, changed_at = MAX(?, changed_at + 1), updated_at = CASE WHEN ? THEN ? ELSE updated_at END
      WHERE slug = ? AND author = ? AND ${live()} AND ${fence}${revClause} RETURNING ${SETTINGS_COLUMNS}, changed_at`)
      .bind(...args);
  }

  async updateSettings(author: string, slug: string, settings: Partial<ShareSettings>, authority: { kind: "token"; id: string }, now: number): Promise<ShareSettings | null> {
    const result = await this.updateSettingsStatement(author, slug, settings, authority, now).first<SettingsRevRow>();
    return result ? settingsFromRow(result) : null;
  }

  async updateSettingsAtomic(
    author: string,
    slug: string,
    settings: Partial<ShareSettings>,
    issuedAt: number,
    now: number,
    expectedRevision?: number,
    includeMeta = false,
  ): Promise<
    | { status: "saved"; settings: ShareSettings; revision: string }
    | { status: "conflict"; current: ShareSettings; revision: string; title?: string; suggestedTags?: TagFacet[] }
    | { status: "stale"; current?: ShareSettings; revision?: string; title?: string; suggestedTags?: TagFacet[] }
    | { status: "missing" }
  > {
    if (!Number.isFinite(issuedAt) || issuedAt <= 0) return { status: "stale" };
    // Access edits always require an expected revision; fail closed with an impossible revision if omitted.
    const checkedRevision =
      expectedRevision !== undefined
        ? expectedRevision
        : settings.visibility !== undefined || settings.emails !== undefined
          ? -1
          : undefined;
    const results = await this.db.batch([
      this.updateSettingsStatement(author, slug, settings, { kind: "author", issuedAt }, now, checkedRevision),
      this.db.prepare("SELECT 1 AS r FROM revocations WHERE at >= ?").bind(issuedAt),
      this.db.prepare(`SELECT title, ${SETTINGS_COLUMNS}, changed_at FROM shares WHERE slug = ? AND author = ? AND ${live()}`).bind(slug, author),
      ...(includeMeta ? [this.tagFacetsStatement(author)] : []),
    ]);
    const updated = results[0]?.results?.[0] as SettingsRevRow | undefined;
    const existing = results[2]?.results?.[0] as SettingsMetaRow | undefined;
    const outcome = decideShareSettingsOutcome(Boolean(updated), results[1]?.results?.length ?? 0, Boolean(existing));
    if (outcome === "saved" && updated) return { status: "saved", settings: settingsFromRow(updated), revision: String(updated.changed_at) };
    const suggestedTags = includeMeta
      ? ((results[3]?.results ?? []) as TagFacet[]).map((t) => ({ key: String(t.key), value: String(t.value), count: Number(t.count) }))
      : undefined;
    if (outcome === "stale") {
      if (includeMeta && existing) {
        return { status: "stale", current: settingsFromRow(existing), title: existing.title, revision: String(existing.changed_at), suggestedTags };
      }
      return { status: "stale" };
    }
    if (outcome === "conflict" && existing) {
      return {
        status: "conflict",
        current: settingsFromRow(existing),
        revision: String(existing.changed_at),
        ...(includeMeta ? { title: existing.title, suggestedTags } : {}),
      };
    }
    return { status: "missing" };
  }

  async deleteShare(author: string, slug: string, tokenId: string, now: number): Promise<boolean> {
    const r = await this.db
      .prepare(`UPDATE shares SET deleted_at = ?, changed_by = ?, changed_at = ?
        WHERE slug = ? AND author = ? AND ${live()} AND ${LIVE_TOKEN}`)
      .bind(now, tokenId, now, slug, author, tokenId)
      .run();
    return r.meta.changes > 0;
  }

  private async hasLegacyD1BodiesTable(): Promise<boolean> {
    const row = await this.db.prepare("SELECT 1 AS n FROM sqlite_master WHERE type = 'table' AND name = 'versions_d1_legacy'").first();
    return row !== null;
  }

  async eraseShare(author: string, slug: string, signedInAt: number): Promise<"erased" | "not-found" | "stale-sign-in"> {
    if (!Number.isFinite(signedInAt) || signedInAt <= 0) return "stale-sign-in";
    const own = `SELECT slug FROM shares WHERE slug = ? AND author = ? AND ${NOT_REVOKED_SINCE}`;
    const legacy = this.knownLegacy ?? await this.hasLegacyD1BodiesTable();
    const results = await this.db.batch([
      this.db.prepare(`INSERT INTO trash (body_key, size, due_at, nonce) SELECT body_key, MAX(size, ${VERSION_FLOOR}), ${CLOCK}, ${TRASH_NONCE} FROM versions WHERE slug IN (${own})
        ON CONFLICT (body_key) DO UPDATE SET due_at = excluded.due_at, size = MAX(trash.size, excluded.size), nonce = excluded.nonce`).bind(slug, author, signedInAt),
      this.db.prepare(`INSERT INTO erase_sweeps (slug, due_at) SELECT slug, ${CLOCK} FROM shares WHERE slug = ? AND author = ? AND ${NOT_REVOKED_SINCE}
        ON CONFLICT (slug) DO UPDATE SET due_at = excluded.due_at`).bind(slug, author, signedInAt),
      this.db.prepare(`DELETE FROM versions WHERE slug IN (${own})`).bind(slug, author, signedInAt),
      ...(legacy ? [this.db.prepare(`DELETE FROM versions_d1_legacy WHERE slug IN (${own})`).bind(slug, author, signedInAt)] : []),
      this.db.prepare(`DELETE FROM share_views WHERE slug IN (${own})`).bind(slug, author, signedInAt),
      this.db.prepare(`DELETE FROM shares WHERE slug = ? AND author = ? AND ${NOT_REVOKED_SINCE}`).bind(slug, author, signedInAt),
      this.db.prepare("SELECT 1 AS r FROM revocations WHERE at >= ?").bind(signedInAt),
    ]);
    return decideEraseShareOutcome(results.at(-2)!.meta.changes, results.at(-1)!.results?.length ?? 0);
  }

  async eraseTarget(author: string, slug: string): Promise<{ title: string; keys: string[] } | null> {
    const rows = (await this.db
      .prepare("SELECT d.title, v.body_key FROM shares d LEFT JOIN versions v ON v.slug = d.slug WHERE d.slug = ? AND d.author = ?")
      .bind(slug, author)
      .all<{ title: string; body_key: string | null }>()).results;
    if (rows.length === 0) return null;
    return { title: rows[0]!.title, keys: rows.flatMap((r) => (r.body_key === null ? [] : [r.body_key])) };
  }

  async eraseStep1(author: string, slug: string, signedInAt: number, limit: number, sinceDay: string) {
    const results = await this.db.batch([
      this.db.prepare("SELECT 1 AS r FROM revocations WHERE at >= ?").bind(signedInAt),
      this.db.prepare("SELECT title FROM shares WHERE slug = ? AND author = ?").bind(slug, author),
      this.recentSharesStatement(author, limit, sinceDay),
    ]);
    const stale = (results[0]?.results?.length ?? 0) > 0;
    const title = (results[1]?.results[0] as { title: string } | undefined)?.title;
    const recent = this.parseRecentShares((results[2]?.results ?? []) as RecentShareRow[]);
    return { stale, target: title !== undefined ? { title } : null, recent };
  }

  async erasePreflight(author: string, slug: string, signedInAt: number) {
    const results = await this.db.batch([
      this.db.prepare("SELECT 1 AS r FROM revocations WHERE at >= ?").bind(signedInAt),
      this.db.prepare("SELECT 1 AS n FROM sqlite_master WHERE type = 'table' AND name = 'versions_d1_legacy'"),
      this.db.prepare("SELECT d.title, v.body_key FROM shares d LEFT JOIN versions v ON v.slug = d.slug WHERE d.slug = ? AND d.author = ?").bind(slug, author),
    ]);
    const stale = (results[0]?.results?.length ?? 0) > 0;
    const legacy = (results[1]?.results?.length ?? 0) > 0;
    this.knownLegacy = legacy;
    const rows = (results[2]?.results ?? []) as { title: string; body_key: string | null }[];
    const target = rows.length === 0 ? null : { title: rows[0]!.title, keys: rows.flatMap((r) => (r.body_key === null ? [] : [r.body_key])) };
    return { stale, target };
  }

  async eraseBodies(slug: string, keys: string[]): Promise<void> {
    const known = new Set(keys);
    const found = new Map<string, number>(keys.map((k) => [k, VERSION_FLOOR]));
    let cursor: string | undefined;
    do {
      const page = await this.bodies.list({ prefix: `bodies/${slug}/`, cursor });
      for (const o of page.objects) found.set(o.key, Math.max(o.size, VERSION_FLOOR));
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    // Keys already in `versions` were ledgered in `trash` atomically by `eraseShare`; only untracked R2 keys need inserting.
    const extra = [...found].filter(([k]) => !known.has(k));
    // Two bound parameters a row: half a cleanup batch keeps each statement within D1's 100; one batch keeps D1 calls <= 1.
    const extraStmts: D1PreparedStatement[] = [];
    for (let i = 0; i < extra.length; i += CLEANUP_BATCH / 2) {
      const chunk = extra.slice(i, i + CLEANUP_BATCH / 2);
      extraStmts.push(this.db.prepare(`INSERT INTO trash (body_key, size, due_at, nonce) VALUES ${chunk.map(() => `(?, ?, ${CLOCK}, ${TRASH_NONCE})`).join(", ")}
        ON CONFLICT (body_key) DO NOTHING`).bind(...chunk.flat()));
    }
    if (extraStmts.length === 1) await extraStmts[0]!.run();
    else if (extraStmts.length > 1) await this.db.batch(extraStmts);
    const names = [...found.keys()];
    // R2 deletes at most 1,000 keys a call.
    for (let i = 0; i < names.length; i += 1000) await this.bodies.delete(names.slice(i, i + 1000));
    const cleanupStmts: D1PreparedStatement[] = [];
    for (let i = 0; i < names.length; i += CLEANUP_BATCH) {
      const chunk = names.slice(i, i + CLEANUP_BATCH);
      cleanupStmts.push(this.db.prepare(`DELETE FROM trash WHERE body_key IN (${chunk.map(() => "?").join(", ")})`).bind(...chunk));
    }
    const clearSweep = this.db.prepare("DELETE FROM erase_sweeps WHERE slug = ?").bind(slug);
    if (cleanupStmts.length > 0) await this.db.batch([...cleanupStmts, clearSweep]);
    else await clearSweep.run();
  }

  async drainEraseSweeps(): Promise<number> {
    const due = (await this.db
      .prepare(`SELECT slug FROM erase_sweeps WHERE due_at <= ${CLOCK} ORDER BY due_at LIMIT ${ERASE_SWEEP_BATCH}`)
      .all<{ slug: string }>()).results;
    let done = 0;
    let firstErr: unknown;
    for (const row of due) {
      try {
        await this.eraseBodies(row.slug, []);
        done++;
      } catch (e) {
        if (firstErr === undefined) firstErr = e;
        console.error("erase sweep", row.slug, e);
        // Back off failing slug so it does not head-of-line block later sweeps.
        await this.db
          .prepare(`UPDATE erase_sweeps SET due_at = ${CLOCK} + 300000 WHERE slug = ?`)
          .bind(row.slug)
          .run()
          .catch(() => {});
      }
    }
    if (firstErr !== undefined && done === 0) throw firstErr;
    return done;
  }

  private listWhere(author: string, q: { tags: [string, string][]; public?: boolean }) {
    const where = ["d.author = ?", live("d.")];
    const args: (string | number)[] = [author];
    for (const [k, v] of q.tags) {
      where.push("json_extract(d.tags, ?) = ?");
      args.push(`$."${k}"`, v);
    }
    if (q.public !== undefined) {
      where.push("d.public = ?");
      args.push(q.public ? 1 : 0);
    }
    return { w: where.join(" AND "), args };
  }

  async listShares(author: string, q: { tags: [string, string][]; public?: boolean; sort: "updated_at" | "created_at"; page: number; pageSize: number }) {
    const { w, args } = this.listWhere(author, q);
    const { limit, offset } = paginationBounds(q.page, q.pageSize, 200);
    const [count, rows] = await this.db.batch<{ n: number } & ShareRow>([
      this.db.prepare(`SELECT COUNT(*) AS n FROM shares d WHERE ${w}`).bind(...args),
      this.db
        .prepare(`SELECT ${SHARE_COLUMNS} FROM shares d LEFT JOIN tokens t ON t.id = d.changed_by
          WHERE ${w} ORDER BY d.${q.sort} DESC, d.slug LIMIT ? OFFSET ?`)
        .bind(...args, limit, offset),
    ]);
    return { total: count?.results[0]?.n ?? 0, rows: (rows?.results ?? []) as ShareRow[] };
  }

  async recentShares(author: string, limit: number) {
    const { total, publicTotal, shares } = await this.recentSharesWithViews(author, limit, "9999-99-99");
    return { total, publicTotal, shares };
  }

  private recentSharesStatement(author: string, limit: number, sinceDay: string) {
    return this.db
      .prepare(`WITH top AS (
          SELECT d.slug, d.title, d.public, d.read_scope, d.tags, d.latest_version, d.created_at, d.updated_at, d.expires_at, t.name AS changed_by_name
          FROM shares d LEFT JOIN tokens t ON t.id = d.changed_by
          WHERE d.author = ?1 AND ${live("d.")} ORDER BY d.updated_at DESC, d.slug LIMIT ?2
        )
        SELECT top.*,
          (SELECT COUNT(*) FROM shares WHERE author = ?1 AND ${live()}) AS total,
          (SELECT COUNT(*) FROM shares WHERE author = ?1 AND ${live()} AND public = 1) AS public_total,
          COALESCE((SELECT SUM(views) FROM share_views WHERE slug = top.slug), 0) AS views_total,
          COALESCE((SELECT SUM(views) FROM share_views WHERE slug = top.slug AND day >= ?3), 0) AS views_recent
        FROM top`)
      .bind(author, limit, sinceDay);
  }

  private parseTags(raw: string | null | undefined): Record<string, string> {
    if (!raw || raw === "{}") return {};
    try {
      const parsed: unknown = JSON.parse(raw);
      return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, string>) : {};
    } catch {
      return {};
    }
  }

  private parseRecentShares(rows: RecentShareRow[], allTags: TagFacet[] = []) {
    const first = rows[0];
    const views = new Map<string, { total: number; recent: number }>();
    for (const r of rows) {
      if (r.views_total > 0 || r.views_recent > 0) views.set(r.slug, { total: r.views_total, recent: r.views_recent });
    }
    return {
      total: first?.total ?? 0,
      publicTotal: first?.public_total ?? 0,
      shares: rows.map(({ total: _t, public_total: _p, views_total: _vt, views_recent: _vr, tags, ...d }) => ({
        ...d,
        tags: this.parseTags(tags),
      })),
      views,
      allTags,
    };
  }

  async recentSharesWithViews(author: string, limit: number, sinceDay: string) {
    const results = await this.db.batch([
      this.recentSharesStatement(author, limit, sinceDay),
      this.tagFacetsStatement(author),
    ]);
    const rows = (results[0]?.results ?? []) as RecentShareRow[];
    const allTags = ((results[1]?.results ?? []) as TagFacet[]).map((t) => ({ key: String(t.key), value: String(t.value), count: Number(t.count) }));
    return this.parseRecentShares(rows, allTags);
  }

  async homeWithErased(author: string, limit: number, sinceDay: string, erasedSlug: string) {
    const results = await this.db.batch([
      this.db.prepare("SELECT 1 AS found FROM shares WHERE slug = ? AND author = ?").bind(erasedSlug, author),
      this.recentSharesStatement(author, limit, sinceDay),
      this.tagFacetsStatement(author),
    ]);
    const exists = (results[0]?.results?.length ?? 0) > 0;
    const allTags = ((results[2]?.results ?? []) as TagFacet[]).map((t) => ({ key: String(t.key), value: String(t.value), count: Number(t.count) }));
    const recent = this.parseRecentShares((results[1]?.results ?? []) as RecentShareRow[], allTags);
    return [exists, recent] as const;
  }

  async uiSharesPage(author: string, q: UiSharesQuery): Promise<{
    total: number;
    publicTotal: number;
    filteredTotal: number;
    shares: UiShareItem[];
    allTags: TagFacet[];
  }> {
    const clauses = ["d.author = ?", live("d.")];
    const args: (string | number)[] = [author];
    if (q.visibility === "public") clauses.push("d.public = 1");
    else if (q.visibility === "private") clauses.push("d.public = 0 AND d.read_scope = 'private'");
    else if (q.visibility === "restricted") clauses.push("d.public = 0 AND d.read_scope = 'restricted'");
    else if (q.visibility === "gated") clauses.push("d.public = 0 AND d.read_scope IS NULL");
    for (const [k, v] of q.tags) {
      if (v === null) {
        clauses.push("json_type(d.tags, ?) IS NOT NULL");
        args.push(`$."${k}"`);
      } else {
        clauses.push("json_extract(d.tags, ?) = ?");
        args.push(`$."${k}"`, v);
      }
    }
    const trimmed = q.q.trim();
    if (trimmed !== "") {
      const escaped = `%${trimmed.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      clauses.push("(LOWER(d.title) LIKE ? ESCAPE '\\' OR LOWER(d.slug) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(t.name, '')) LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM json_each(d.tags) j WHERE LOWER(j.key) LIKE ? ESCAPE '\\' OR LOWER(CAST(j.value AS TEXT)) LIKE ? ESCAPE '\\'))");
      args.push(escaped, escaped, escaped, escaped, escaped);
    }
    const { limit, offset } = paginationBounds(q.page, q.pageSize, 100);
    const w = clauses.join(" AND ");
    const dir = q.sortDir === "asc" ? "ASC" : "DESC";
    const orderBy = q.sortBy === "created_at" ? `d.created_at ${dir}, d.slug ASC`
      : q.sortBy === "title" ? `LOWER(d.title) ${dir}, d.slug ASC`
      : q.sortBy === "latest_version" ? `d.latest_version ${dir}, d.updated_at DESC, d.slug ASC`
      : q.sortBy === "views_recent" ? `views_recent ${dir}, d.updated_at DESC, d.slug ASC`
      : q.sortBy === "views_total" ? `views_total ${dir}, views_recent DESC, d.updated_at DESC, d.slug ASC`
      : q.sortBy === "visibility" ? `CASE WHEN d.public = 1 THEN 3 WHEN d.read_scope IS NULL THEN 2 WHEN d.read_scope = 'restricted' THEN 1 ELSE 0 END ${dir}, d.updated_at DESC, d.slug ASC`
      : `d.updated_at ${dir}, d.slug ASC`;

    const results = await this.db.batch([
      this.db.prepare(`SELECT
          (SELECT COUNT(*) FROM shares WHERE author = ? AND ${live()}) AS total,
          (SELECT COUNT(*) FROM shares WHERE author = ? AND ${live()} AND public = 1) AS public_total,
          (SELECT COUNT(*) FROM shares d LEFT JOIN tokens t ON t.id = d.changed_by WHERE ${w}) AS filtered_total`)
        .bind(author, author, ...args),
      this.db.prepare(`SELECT d.slug, d.title, d.public, d.read_scope, d.tags, d.latest_version,
          d.created_at, d.updated_at, d.expires_at, t.name AS changed_by_name,
          COALESCE((SELECT SUM(views) FROM share_views WHERE slug = d.slug), 0) AS views_total,
          COALESCE((SELECT SUM(views) FROM share_views WHERE slug = d.slug AND day >= ?), 0) AS views_recent
        FROM shares d LEFT JOIN tokens t ON t.id = d.changed_by
        WHERE ${w}
        ORDER BY ${orderBy}
        LIMIT ? OFFSET ?`)
        .bind(q.sinceDay, ...args, limit, offset),
      this.tagFacetsStatement(author),
    ]);

    const counts = (results[0]?.results?.[0] ?? { total: 0, public_total: 0, filtered_total: 0 }) as { total: number; public_total: number; filtered_total: number };
    const rows = (results[1]?.results ?? []) as (ShareScope & {
      slug: string; title: string; tags: string; latest_version: number; created_at: number; updated_at: number;
      expires_at: number | null; changed_by_name: string | null; views_total: number; views_recent: number;
    })[];
    const allTags = ((results[2]?.results ?? []) as TagFacet[]).map((t) => ({ key: String(t.key), value: String(t.value), count: Number(t.count) }));
    return {
      total: Number(counts.total ?? 0),
      publicTotal: Number(counts.public_total ?? 0),
      filteredTotal: Number(counts.filtered_total ?? 0),
      shares: rows.map((r) => ({
        slug: r.slug,
        title: r.title,
        public: r.public,
        read_scope: r.read_scope,
        tags: this.parseTags(r.tags),
        latest_version: r.latest_version,
        created_at: r.created_at,
        updated_at: r.updated_at,
        expires_at: r.expires_at,
        changed_by_name: r.changed_by_name,
        views_recent: Number(r.views_recent ?? 0),
        views_total: Number(r.views_total ?? 0),
      })),
      allTags,
    };
  }

  async uiTokensPage(author: string, q: UiTokensQuery): Promise<{
    total: number;
    activeTotal: number;
    revokedTotal: number;
    filteredTotal: number;
    tokens: UiTokenItem[];
  }> {
    const clauses = ["author = ?"];
    const args: (string | number)[] = [author];
    if (q.status === "active") clauses.push("revoked_at IS NULL");
    else if (q.status === "revoked") clauses.push("revoked_at IS NOT NULL");
    const trimmed = q.q.trim();
    if (trimmed !== "") {
      const escaped = `%${trimmed.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      clauses.push("(LOWER(name) LIKE ? ESCAPE '\\' OR LOWER(id) LIKE ? ESCAPE '\\')");
      args.push(escaped, escaped);
    }
    const { limit, offset } = paginationBounds(q.page, q.pageSize, 100);
    const w = clauses.join(" AND ");
    const dir = q.sortDir === "asc" ? "ASC" : "DESC";
    const orderBy = q.sortBy === "name" ? `LOWER(name) ${dir}, id ASC`
      : q.sortBy === "last_used_at" ? `COALESCE(last_used_at, 0) ${dir}, created_at DESC, id ASC`
      : q.sortBy === "status" ? `CASE WHEN revoked_at IS NULL THEN 1 ELSE 0 END ${dir}, created_at DESC, id ASC`
      : `created_at ${dir}, id ASC`;

    const results = await this.db.batch([
      this.db.prepare(`SELECT
          (SELECT COUNT(*) FROM tokens WHERE author = ?) AS total,
          (SELECT COUNT(*) FROM tokens WHERE author = ? AND revoked_at IS NULL) AS active_total,
          (SELECT COUNT(*) FROM tokens WHERE author = ? AND revoked_at IS NOT NULL) AS revoked_total,
          (SELECT COUNT(*) FROM tokens WHERE ${w}) AS filtered_total`)
        .bind(author, author, author, ...args),
      this.db.prepare(`SELECT id, name, created_at, last_used_at, revoked_at
        FROM tokens
        WHERE ${w}
        ORDER BY ${orderBy}
        LIMIT ? OFFSET ?`)
        .bind(...args, limit, offset),
    ]);

    const counts = (results[0]?.results?.[0] ?? { total: 0, active_total: 0, revoked_total: 0, filtered_total: 0 }) as {
      total: number; active_total: number; revoked_total: number; filtered_total: number;
    };
    const rows = (results[1]?.results ?? []) as UiTokenItem[];
    return {
      total: Number(counts.total ?? 0),
      activeTotal: Number(counts.active_total ?? 0),
      revokedTotal: Number(counts.revoked_total ?? 0),
      filteredTotal: Number(counts.filtered_total ?? 0),
      tokens: rows.map((r) => ({
        id: r.id,
        name: r.name,
        created_at: r.created_at,
        last_used_at: r.last_used_at,
        revoked_at: r.revoked_at,
      })),
    };
  }

  async versions(author: string, slug: string) {
    const r = await this.db
      .prepare(`SELECT v.n, v.kind, v.size, v.created_at, v.token_id, t.name AS token_name FROM versions v
        JOIN shares d ON d.slug = v.slug AND d.author = ? AND ${live("d.")}
        LEFT JOIN tokens t ON t.id = v.token_id WHERE v.slug = ? ORDER BY v.n DESC`)
      .bind(author, slug)
      .all<{ n: number; kind: Kind; size: number; created_at: number; token_id: string; token_name: string | null }>();
    return r.results;
  }

  async versionMeta(author: string, slug: string, n: number): Promise<VersionMetaRow | null> {
    return this.db
      .prepare(`SELECT v.n, v.kind, v.body_key, v.files, v.size, v.created_at, v.token_id FROM versions v
        JOIN shares d ON d.slug = v.slug AND d.author = ? AND ${live("d.")} WHERE v.slug = ? AND v.n = ?`)
      .bind(author, slug, n)
      .first<VersionMetaRow>();
  }

  async version(author: string, slug: string, n: number) {
    const row = await this.versionMeta(author, slug, n);
    if (!row) return null;
    const meta = { n: row.n, kind: row.kind, body_key: row.body_key, size: row.size, created_at: row.created_at, token_id: row.token_id };
    if (row.kind === "site") return { ...meta, body: null, files: listIndex(row.files ?? "{}") };
    const body = await this.body(row.body_key);
    if (body === null) console.error("missing body", row.body_key);
    return body === null ? null : { ...meta, body, files: null };
  }

  async viewableVersion(author: string, slug: string, publicOnly: boolean, n: number | null, reader?: ShareReader) {
    return this.db
      .prepare(`SELECT v.n, v.kind, v.body_key,
          CASE WHEN v.kind = 'site' THEN json_extract(v.files, '$."index.html"') END AS index_entry
        FROM shares d JOIN versions v ON v.slug = d.slug AND v.n = COALESCE(?, d.latest_version)
        WHERE d.slug = ? AND d.author = ? AND ${live("d.")} ${publicOnly ? "AND d.public = 1" : READER}`)
      .bind(n, slug, author, ...(publicOnly ? [] : readerArgs(reader)))
      .first<{ n: number; kind: Kind; body_key: string; index_entry: string | null }>();
  }

  async viewableWithVersions(author: string, slug: string, publicOnly: boolean, reader?: ShareReader) {
    const r = await this.db
      .prepare(`SELECT d.slug, d.title, d.description, d.public, d.read_scope, d.latest_version, d.updated_at, d.expires_at, v.n, v.kind
        FROM shares d
        JOIN versions v ON v.slug = d.slug
        WHERE d.slug = ? AND d.author = ? AND ${live("d.")} ${publicOnly ? "AND d.public = 1" : READER} ORDER BY v.n DESC`)
      .bind(slug, author, ...(publicOnly ? [] : readerArgs(reader)))
      .all<ShareScope & { slug: string; title: string; description: string | null; latest_version: number; updated_at: number; expires_at: number | null; n: number; kind: Kind }>();
    const first = r.results[0];
    return first ? { share: first, kept: r.results.map((x) => x.n), kinds: new Map(r.results.map((x) => [x.n, x.kind])) } : null;
  }

  async siteFile(author: string, slug: string, publicOnly: boolean, n: number, path: string, reader?: ShareReader): Promise<{ key: string; entry: SiteEntry } | null> {
    const rawPath = path;
    const safe = !path.includes('"') && !path.includes("\\");
    // Bind `$."..."` directly to avoid `json_each` virtual-table overhead (still linear in SQLite text JSON); preserve `.bind(n, path, slug, author)` for mutation anchors.
    if (safe) path = `$."${path}"`;
    const row = await this.db
      .prepare(`SELECT v.body_key, ${safe ? "json_extract(v.files, ?2)" : "(SELECT j.value FROM json_each(v.files) j WHERE j.key = ?2)"} AS entry
        FROM shares d JOIN versions v ON v.slug = d.slug AND v.n = ?1 AND v.kind = 'site'
        WHERE d.slug = ?3 AND d.author = ?4 AND ${live("d.")} ${publicOnly ? "AND d.public = 1" : READER}`)
      .bind(n, path, slug, author, ...(publicOnly ? [] : readerArgs(reader)))
      .first<{ body_key: string; entry: string | null }>();
    return row?.entry != null ? { key: row.body_key, entry: decodeEntry(rawPath, row.entry) } : null;
  }

  async siteBytes(f: { key: string; entry: SiteEntry }): Promise<ReadableStream<Uint8Array> | null> {
    // An empty file has no bytes to read, and R2 has no zero-length range.
    if (f.entry.csize === 0) return new Blob([]).stream();
    const obj = await this.bodies.get(f.key, { range: { offset: f.entry.offset, length: f.entry.csize } });
    if (!obj) {
      console.error("missing body", f.key);
      return null;
    }
    return entryStream(obj.body, f.entry);
  }
}
