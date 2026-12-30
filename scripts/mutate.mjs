#!/usr/bin/env node
// The mutation gate: each entry below plants one violation in a throwaway copy of the tracked files and runs the test
// that guards it there; the tracked source is never written. Several copies under .scratch/mutate/ run at once.
import { execFileSync, spawn } from "node:child_process";
import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { classifyMutation } from "./mutation-reporter.mjs";

const MUTATIONS = [
  ["the Author loses private Share access", "src/store.ts", "(? = d.author OR d.read_scope IS NULL)", "(? = d.author AND d.read_scope IS NULL)", "test/share-settings.test.ts"],
  ["settings refuse the signed-in Author", "src/share-settings.ts", 'if (!visitor.isAuthor || (req.method', 'if (!visitor.isAuthor || req.method === "GET" || (req.method', "test/share-settings.test.ts"],
  ["settings reject a same-origin save", "src/share-settings.ts", 'if (req.method === "POST" && !sameOrigin)', 'if (req.method === "POST")', "test/share-settings-ui.test.ts"],
  ["non-Author reaches Author UI API", "src/index.ts", '  if (path.startsWith("/ui/api/")) {\n    if (!isAuthor) return lost();', '  if (path.startsWith("/ui/api/")) {\n    if (false) return lost();', "test/ui-app.test.ts"],
  ["UI settings API skips same-origin CSRF check", "src/ui-api.ts", 'if (!sameOrigin) return fail(403, "refused", "This change did not come from this Instance\'s own page.");', 'if (false) return fail(403, "refused", "This change did not come from this Instance\'s own page.");', "test/ui-app.test.ts"],
  ["UI settings API skips stale sign-in check", "src/ui-api.ts", 'if (result.status === "stale") return fail(403, "stale_sign_in", "Sign in again to save settings.");', 'if (false) return fail(403, "stale_sign_in", "Sign in again to save settings.");', "test/ui-app.test.ts"],
  ["UI settings atomic revision check is skipped", "src/store.ts", "    const checkedRevision =\n      expectedRevision !== undefined\n        ? expectedRevision\n        : settings.visibility !== undefined || settings.emails !== undefined\n          ? -1\n          : undefined;", "    const checkedRevision = undefined;", "test/ui-app.test.ts"],
  ["a guest Site ticket loses its audience", "src/index.ts", "instanceSignIn ? cfg.aud : guestTicketAudience(cfg)", "instanceSignIn ? cfg.aud : null", "test/sites.test.ts"],
  ["distinct guest audiences are rejected", "src/config.ts", "if (guestAud === aud) return null;", "if (guestAud) return null;", "test/config.test.ts"],
  ["publication retains the previous narrow scope", "src/store.ts", "read_scope = CASE WHEN ? THEN ? ELSE read_scope END", "read_scope = CASE WHEN ? AND NOT COALESCE(?1, public) THEN ? ELSE read_scope END", "test/share-settings.test.ts"],
  ["shares lose the sandbox header", "src/index.ts", "const RAW_HEADERS = {\n  \"content-security-policy\": `sandbox ${SHARE_SANDBOX}; frame-ancestors 'self'`,", "const RAW_HEADERS = {\n  \"content-security-policy\": `frame-ancestors 'self'`,", "test/viewer.test.ts"],
  ["the sandbox allows same-origin", "src/pages.ts", '"allow-scripts allow-popups allow-popups-to-escape-sandbox"', '"allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"', "test/viewer.test.ts"],
  ["responses become cacheable", "src/http.ts", '"cache-control": "no-store"', '"cache-control": "public, max-age=60"', "test/viewer.test.ts"],
  ["the JWT signature is not checked", "src/access.ts", "const { payload } = await jwtVerify(token, keys(cfg.teamUrl), {", "const payload = JSON.parse(atob(token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))); void ({", "test/viewer.test.ts"],
  ["the audience is not checked", "src/access.ts", "audience,", "", "test/viewer.test.ts"],
  ["the Allowlist is not checked", "src/access.ts", "return signed && cfg.allowlist.has(signed.email) ? signed : null;", "return signed;", "test/viewer.test.ts"],
  ["a request without Fetch Metadata skips the Origin check", "src/index.ts", 'return req.headers.get("origin") === url.origin;', "return true;", "test/viewer.test.ts"],
  ["public paths serve Gated Shares", "src/index.ts", "serveShare(env, cfg, url, \"p\", view[2]!, mode, null)", "serveShare(env, cfg, url, \"s\", view[2]!, mode, null)", "test/viewer.test.ts"],
  ["paths match loosely", "src/index.ts", "const VIEW = /^\\/(s|p)\\/([A-Za-z0-9]{12})(\\/raw|\\/pdf)?$/;", "const VIEW = /^\\/+(s|p)\\/([A-Za-z0-9]{12})(\\/raw|\\/pdf)?\\/?/i;", "test/viewer.test.ts"],
  ["a deleted Share's body stays viewable", "src/store.ts", "AND ${live(\"d.\")} ${publicOnly ? \"AND d.public = 1\" : READER}`)\n      .bind(n, slug, author, ...(publicOnly ? [] : readerArgs(reader)))", "${publicOnly ? \"AND d.public = 1\" : READER}`)\n      .bind(n, slug, author, ...(publicOnly ? [] : readerArgs(reader)))", "test/viewer.test.ts"],
  ["a deleted Share's viewer page stays viewable", "src/store.ts", "AND ${live(\"d.\")} ${publicOnly ? \"AND d.public = 1\" : READER} ORDER BY", "${publicOnly ? \"AND d.public = 1\" : READER} ORDER BY", "test/viewer.test.ts"],
  ["a Gated Share's body is served on /p/", "src/store.ts", "${live(\"d.\")} ${publicOnly ? \"AND d.public = 1\" : READER}`)\n      .bind(n, slug, author, ...(publicOnly ? [] : readerArgs(reader)))", "${live(\"d.\")} ${publicOnly ? \"\" : READER}`)\n      .bind(n, slug, author, ...(publicOnly ? [] : readerArgs(reader)))", "test/viewer.test.ts"],
  ["a Gated Share's viewer page is served on /p/", "src/store.ts", '${publicOnly ? "AND d.public = 1" : READER} ORDER BY', '${publicOnly ? "" : READER} ORDER BY', "test/viewer.test.ts"],
  ["a restricted recipient loses access to the Share", "src/store.ts", "d.read_scope = 'restricted' AND EXISTS", "d.read_scope IS NULL AND d.read_scope = 'restricted' AND EXISTS", "test/share-settings.test.ts"],
  ["saving Private loses retained recipient settings", "src/store.ts", "ELSE COALESCE(?, recipient_emails) END", "ELSE COALESCE(?, '[]') END", "test/share-settings.test.ts"],
  ["a restricted Share ignores the recipient email", "src/store.ts", "FROM json_each(d.recipient_emails) WHERE value = ?", "FROM json_each(d.recipient_emails) WHERE ? IS NOT NULL", "test/share-settings.test.ts"],
  ["a revoked Author sign-in can still save settings", "src/store.ts", 'const fence = authority.kind === "token" ? LIVE_TOKEN : NOT_REVOKED_SINCE;', 'const fence = authority.kind === "token" ? LIVE_TOKEN : "? IS NOT NULL";', "test/share-settings.test.ts"],
  ["a token can mint tokens", "src/api.ts", "  route(\"DELETE /api/tokens/:id", "  route(\"POST /api/tokens\", tokenOnly, () => json(201, { token: \"hg_\" })),\n  route(\"DELETE /api/tokens/:id", "test/api.test.ts"],
  ["revoked tokens keep working", "src/store.ts", "WHERE digest IN (?, ?) AND revoked_at IS NULL", "WHERE digest IN (?, ?)", "test/api.test.ts"],
  ["a Viewer reaches the token page", "src/index.ts", 'if (!isAuthor) return lost();\n    if (req.method === "GET" && path === "/tokens") return html(200, tokensPage(visitor, await store.listTokens(cfg.author), undefined, undefined, true));', 'if (req.method === "GET" && path === "/tokens") return html(200, tokensPage(visitor, await store.listTokens(cfg.author), undefined, undefined, true));', "test/viewer.test.ts"],
  ["minted token page loads Author UI scripts", "src/pages.ts", "const useApp = interactive && v.isAuthor && tokens.length > 0 && !created && !error;", "const useApp = v.isAuthor && tokens.length > 0;", "test/ui-app.test.ts"],
  ["a Viewer's home lists Shares", "src/index.ts", "isAuthor ? store.recentSharesWithViews(cfg.author, HOME_SHARES, dayFrom(Date.now(), -29)) : null", "store.recentSharesWithViews(cfg.author, HOME_SHARES, dayFrom(Date.now(), -29))", "test/home.test.ts"],
  ["the home lists deleted Shares", "src/store.ts", " AND ${live(\"d.\")} ORDER BY d.updated_at DESC", " ORDER BY d.updated_at DESC", "test/home.test.ts"],
  ["the home lists another Author's Shares", "src/store.ts", "WHERE d.author = ?1 AND ", "WHERE ", "test/home.test.ts"],
  ["the home counts another Author's Shares", "src/store.ts", "(SELECT COUNT(*) FROM shares WHERE author = ?1 AND ${live()}) AS total", "(SELECT COUNT(*) FROM shares WHERE ${live()}) AS total", "test/home.test.ts"],
  ["a Share title on the home is not escaped", "src/pages.ts", '<a href="/s/${d.slug}">${escapeHtml(d.title)}</a>', '<a href="/s/${d.slug}">${d.title}</a>', "test/home.test.ts"],
  ["a Publisher name on the home is not escaped", "src/pages.ts", "${escapeHtml(d.changed_by_name)}", "${d.changed_by_name}", "test/home.test.ts"],
  ["a cross-site request passes the Fetch Metadata check", "src/index.ts", 'if (site !== null) return site === "same-origin";', "if (site !== null) return true;", "test/browser.test.ts"],
  ["raw Shares send a referrer", "src/index.ts", 'const RAW_HEADERS = {\n  "content-security-policy": `sandbox ${SHARE_SANDBOX}; frame-ancestors \'self\'`,\n  "referrer-policy": "no-referrer",\n};', 'const RAW_HEADERS = {\n  "content-security-policy": `sandbox ${SHARE_SANDBOX}; frame-ancestors \'self\'`,\n};', "test/viewer.test.ts"],
  ["raw Shares lose Cross-Origin-Resource-Policy", "src/http.ts", '"cross-origin-resource-policy": "same-origin",', "", "test/viewer.test.ts"],
  ["responses lose nosniff", "src/http.ts", '"x-content-type-options": "nosniff",', "", "test/viewer.test.ts"],
  ["plain http is served", "src/index.ts", "  const insecure = cleartext(req, url);\n  if (insecure) return insecure;\n", "", "test/transport.test.ts"],
  ["an API request over plain http is redirected, not refused", "src/index.ts", 'if (url.pathname === "/api" || url.pathname.startsWith("/api/") || (req.method !== "GET" && req.method !== "HEAD")) {', "if (false) {", "test/transport.test.ts"],
  ["a change over plain http is redirected, not refused", "src/index.ts", ' || (req.method !== "GET" && req.method !== "HEAD")) {', ") {", "test/transport.test.ts"],
  ["bare /api over plain http is redirected, not refused", "src/index.ts", 'if (url.pathname === "/api" || url.pathname.startsWith("/api/")', 'if (url.pathname.startsWith("/api/")', "test/transport.test.ts"],
  ["the https redirect keeps a plain http port", "src/index.ts", '  secure.port = "";\n', "", "test/transport.test.ts"],
  ["a hostname that starts like loopback passes as loopback", "src/index.ts", "LOOPBACK.has(url.hostname)", "[...LOOPBACK].some((h) => url.hostname.startsWith(h))", "test/transport.test.ts"],
  ["responses lose HSTS", "src/http.ts", '"strict-transport-security": "max-age=31536000",', "", "test/transport.test.ts"],
  ["the project config may be a FIFO", "packages/cli/src/config.ts", '    if (!(await fh.stat()).isFile()) throw new CliError("unsafe_path", `${path} is not a regular file.`);\n', "", "test/cli-safety.test.ts"],
  ["the project config has no size cap", "packages/cli/src/config.ts", "      if (n > MAX_CONFIG_BYTES) throw new CliError(", "      if (false) throw new CliError(", "test/cli-safety.test.ts"],
  ["the project config is parsed with a backtracking pattern", "packages/cli/src/config.ts", String.raw`  for (const line of text.split(/\r?\n/)) {
    const m = API_URL.exec(line);
    if (m) return m[1] || m[2] || null;
  }
  return null;`, String.raw`  const m = /^\s*api_url\s*=\s*(?:"([^"]*)"|'([^']*)')\s*(?:#.*)?$/m.exec(text);
  return m?.[1] || m?.[2] || null;`, "test/cli-config.test.ts"],
  ["the Access cookie goes with cross-site requests", "scripts/setup.mjs", 'same_site_cookie_attribute: "lax",', "", "test/operator.test.ts"],
  ["the Access cookie is readable by scripts", "scripts/setup.mjs", "http_only_cookie_attribute: true,", "http_only_cookie_attribute: false,", "test/operator.test.ts"],
  ["guest Access accepts a different IdP list", "scripts/setup.mjs", " || !sameStrings(app.allowed_idps, expected.allowed_idps)", "", "test/operator.test.ts"],
  ["smoke sends its requests back to back", "scripts/smoke.mjs", "  if (wait > 0) await new Promise((r) => setTimeout(r, wait));\n", "", "test/reviewer-release-tools.test.ts"],
  ["bench --live loads pages back to back", "scripts/bench.ts", "    await pace(2);\n", "", "test/reviewer-release-tools.test.ts"],
  ["bench --live sends its API requests back to back", "scripts/bench.ts", "  await pace(1);\n  return request(", "  return request(", "test/reviewer-release-tools.test.ts"],
  ["smoke accepts an Instance that answers plain http", "scripts/smoke.mjs", 'must(upgraded || (p === "/api/shares" && r.status === 403)', "must(true", "test/reviewer-release-tools.test.ts"],
  ["the not-found page is not sandboxed", "src/pages.ts", "</main>`, { sandbox: true });", "</main>`);", "test/viewer.test.ts"],
  ["a token of another Author is accepted", "src/api.ts", 'if (row.author !== cfg.author) return fail(401, "unauthorized", "This token belongs to no Author on this Instance.");', "", "test/api-versions-owner.test.ts"],
  ["pruned bodies stay in R2", "src/store.ts", "await this.bodies.delete(rows.map((r) => r.body_key));", "", "test/storage.test.ts"],
  ["publishing can carry the gate field", "src/api.ts", 'if (key === "public") throw new HttpError(400, "invalid_arg", "Publishing never changes the gate. Use POST /api/shares/:slug/visibility.");', 'if (key === "public") continue;', "test/api.test.ts"],
  ["the size cap counts characters", "src/api.ts", "const size = new TextEncoder().encode(body.html).length;", "const size = body.html.length;", "test/api.test.ts"],
  ["the Version window is not enforced", "src/store.ts", "AND n <= (SELECT latest_version FROM shares WHERE slug = ?) - ${KEEP_VERSIONS}", "AND n <= (SELECT latest_version FROM shares WHERE slug = ?) - 1000", "test/api.test.ts"],
  ["missing settings fail open", "src/config.ts", "if (!teamUrl || !TEAM_URL.test(teamUrl) || !URL.canParse(teamUrl) || !aud || !author || !EMAIL.test(author)) return null;", "", "test/limits.test.ts"],
  ["the team URL may be plain http anywhere", "src/config.ts", "const TEAM_URL = /^(https:\\/\\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+|http:\\/\\/(127\\.0\\.0\\.1|localhost)(:[0-9]{1,5})?)$/i;", "const TEAM_URL = /^https?:\\/\\/[^/]+$/;", "test/limits.test.ts"],
  ["API paths under a Share match loosely", "src/api.ts", 'VALUES[name] ?? "([^/]*)")}$`)', 'VALUES[name] ?? "([^/]*)")}`)', "test/api.test.ts"],
  ["a request body is read to its end before the cap", "src/http.ts", "    if (size > max) return null;\n", "", "test/limits.test.ts"],
  ["the token form has no size cap", "src/index.ts", "const raw = await readCapped(req, MAX_FORM_BYTES);", "const raw = await readCapped(req, 1e12);", "test/viewer.test.ts"],
  ["a refused publish uploads anyway", "src/store.ts", "    if (!reserved.meta.changes) return null;\n", "", "test/storage.test.ts"],
  ["a written Version leaves its upload in the ledger", "src/store.ts", "const results = await this.db.batch([...statements, claim]);", "const results = await this.db.batch([...statements]);", "test/limits.test.ts"],
  ["an expired reservation can be claimed", "src/store.ts", "due_at > ${CLOCK}", "due_at > 0", "test/store-expiry.test.ts"],
  ["no storage cap", "src/store.ts", 'const ROOM = `(SELECT COALESCE(SUM(${COST}), 0) FROM versions) + (SELECT COALESCE(SUM(CASE WHEN body_key LIKE \'blobs/%\' THEN size ELSE MAX(size, ${VERSION_FLOOR}) END), 0) FROM trash) + (SELECT COALESCE(SUM(size), 0) FROM blobs WHERE ref_count > 0) + ? <= ?`;', 'const ROOM = "(? > -1 OR ? > -1)";', "test/limits.test.ts"],
  ["the gate check follows API redirects", "scripts/lib.ts", "redirect: \"manual\", ", "", "test/operator.test.ts"],
  ["gate requests have no deadline", "scripts/setup.mjs", "const signal = AbortSignal.timeout(Math.min(10_000, left));", "const signal = undefined;", "test/operator.test.ts"],
  ["the gate check polls past its budget", "scripts/setup.mjs", "    if (left <= 0) break;\n", "", "test/operator.test.ts"],
  ["setup lets Wrangler and cf use different accounts", "scripts/setup.mjs", "if (c[0].id !== mine.id) throw new Error(", "if (false) throw new Error(", "test/operator.test.ts"],
  ["setup reads only the first page of Workers", "scripts/setup.mjs", "if (batch.length === 0) return all;", "if (batch.length >= 0) return all.concat(batch);", "test/operator.test.ts"],
  ["setup moves another Worker's Custom Domain", "scripts/setup.mjs", "if (other) throw new Error(", "if (false) throw new Error(", "test/operator.test.ts"],
  ["setup replaces a DNS record it does not own", "scripts/setup.mjs", "if (foreign) throw new Error(", "if (false) throw new Error(", "test/operator.test.ts"],
  ["the gate check accepts another team's sign-in", "scripts/setup.mjs", "if (to.origin !== teamUrl) return false;", "", "test/operator.test.ts"],
  ["the gate check accepts another application's sign-in", "scripts/setup.mjs", 'if (to.searchParams.get("kid") !== aud) return false;', "", "test/operator.test.ts"],
  ["the gate check accepts another hostname's sign-in", "scripts/setup.mjs", "return to.pathname === `/cdn-cgi/access/login/${host}`;", "return true;", "test/operator.test.ts"],
  ["setup accepts a domain outside its zones", "scripts/setup.mjs", "if (!zone) throw new Error(", "if (false) throw new Error(", "test/operator.test.ts"],
  ["setup accepts a zone that is not active", "scripts/setup.mjs", '.find((z) => z.name === name && z.status === "active");', ".find((z) => z.name === name);", "test/operator.test.ts"],
  ["setup trusts a malformed cf answer", "scripts/setup.mjs", "if (!Array.isArray(out)) throw new Error(", "if (false) throw new Error(", "test/operator.test.ts"],
  ["setup writes before it checks the domain", "scripts/setup.mjs", "    checkDomain(inst, cf);\n", "", "test/operator.test.ts"],
  ["setup replaces a foreign address record", "scripts/setup.mjs", "ADDRESS_TYPES.has(r.type) && ", "false && ", "test/operator.test.ts"],
  ["the first deploy answers at the custom domain", "scripts/setup.mjs", "...(open && inst.domain ?", "...(inst.domain ?", "test/operator.test.ts"],
  ["an Instance with a Custom Domain stays on workers.dev", "scripts/setup.mjs", "workers_dev: open && !inst.domain,", "workers_dev: open,", "test/operator.test.ts"],
  ["setup accepts a deploy that left workers.dev on beside the domain", "scripts/setup.mjs", "if (dev) throw", "if (false) throw", "test/operator.test.ts"],
  ["an Instance records every request", "scripts/setup.mjs", "invocation_logs: false", "invocation_logs: true", "test/operator.test.ts"],
  ["an Instance records traces", "scripts/setup.mjs", "traces: { enabled: false }", "traces: { enabled: true }", "test/operator.test.ts"],
  ["no rate limit", "src/api.ts", "else if (!(await env.WRITE_LIMIT.limit({ key: c.token.id })).success)", "else if (false)", "test/limits.test.ts"],
  ["the CLI follows redirects with its token", "packages/cli/src/api.ts", 'redirect: "manual",', 'redirect: "follow",', "test/cli-safety.test.ts"],
  ["the CLI sends plain http beyond loopback", "packages/cli/src/config.ts", 'if (u.protocol !== "https:" && !(u.protocol === "http:" && LOOPBACK.has(u.hostname))) {', "if (false) {", "test/cli-safety.test.ts"],
  ["the CLI reads an answer of any size", "packages/cli/src/api.ts", "if (size > MAX_RESPONSE_BYTES) break;", "", "test/cli-safety.test.ts"],
  ["a title's newline forges a row", "packages/cli/src/bin.ts", 'const cell = (s: string) => s.replace(/[\\t\\n]/g, " ");', "const cell = (s: string) => s;", "test/cli-safety.test.ts"],
  ["a server's error message forges a hint line", "packages/cli/src/bin.ts", "`error: ${cell(e.message)}", "`error: ${e.message}", "test/cli-safety.test.ts"],
  ["publish follows a link on the way to the file (macOS)", "packages/cli/src/files.ts", "open(real, flags | O_NOFOLLOW_ANY)", "open(real, flags)", "test/cli-safety.test.ts", "darwin"],
  ["publish follows a link on the way to the file (Linux)", "packages/cli/src/files.ts", "if (resolved !== path) {", "if (false) {", "test/cli-safety.test.ts", "linux"],
  ["a token name may carry control characters", "src/index.ts", "if (!name || name.length > 64 || /(?![\\u200c\\u200d])[\\p{Cc}\\p{Cf}]/u.test(name)) {", "if (!name || name.length > 64) {", "test/viewer.test.ts"],
  ["the token command prints control characters", "scripts/token.mjs", 'const name = t.name.replace(/(?![\\u200c\\u200d])[\\p{Cc}\\p{Cf}]/gu, "");', "const name = t.name;", "test/workerd.test.ts"],
  ["the CLI prints tokens", "packages/cli/src/bin.ts", 'const redact = (s: string) => s.replace(/hg_[A-Za-z0-9]{40}/g, "hg_…");', "const redact = (s: string) => s;", "test/cli-safety.test.ts"],
  ["an environment token goes to the Instance a project file names", "packages/cli/src/config.ts", "if (!env.HTMLGATE_URL?.trim()) {", "if (false) {", "test/cli.test.ts"],
  ["a stored token goes to any Instance", "packages/cli/src/config.ts", "const token = (await readStore(p.store))[chosen.api_url];", "const token = Object.values(await readStore(p.store))[0];", "test/cli.test.ts"],
  ["login takes its URL from the project config", "packages/cli/src/bin.ts", "const raw = args[0] ?? envUrl;", "const raw = args[0] ?? envUrl ?? (await selectInstance(p, process.env)).api_url;", "test/cli.test.ts"],
  ["login saves a token it never checked", "packages/cli/src/bin.ts", "  await new InstanceApi(origin, token).listShares({ pageSize: 1 });\n  await save(p, origin, token);", "  await save(p, origin, token);", "test/cli.test.ts"],
  ["the credential store is readable by others", "packages/cli/src/config.ts", 'const fh = await open(tmp, "wx", 0o600);', 'const fh = await open(tmp, "wx", 0o644);', "test/cli.test.ts"],
  ["login writes through a symlink", "packages/cli/src/config.ts", "if (st.isSymbolicLink()) throw", "if (false) throw", "test/cli.test.ts"],
  ["a matched upsert drops the Share's other tags", "packages/cli/src/bin.ts", "matched ? fields : { ...fields, ...(hasMeta ? { metadata } : {}) }", "{ ...fields, ...(hasMeta ? { metadata } : {}) }", "test/cli.test.ts"],
  ["the CLI waits forever on a stalled answer", "packages/cli/src/api.ts", "        signal: AbortSignal.timeout(TIMEOUT_MS),\n", "", "test/reviewer-cli-fork.test.ts"],
  ["a relative XDG_CONFIG_HOME puts credentials in the project", "packages/cli/src/config.ts", "env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME) ?", "env.XDG_CONFIG_HOME ?", "test/cli.test.ts"],
  ["a loose credentials directory stays loose", "packages/cli/src/config.ts", "  await chmod(dir, 0o700);", "  void chmod;", "test/reviewer-cli-fork.test.ts"],
  ["login sends the environment's token to any Instance", "packages/cli/src/bin.ts", "envToken && envUrl && instanceOrigin(envUrl) === origin)", "envToken)", "test/cli.test.ts"],
  ["a stored origin is trusted as written", "packages/cli/src/config.ts", 'if (typeof token !== "string" || !isOrigin(origin)) throw damaged();', 'if (typeof token !== "string") throw damaged();', "test/reviewer-cli-redesign.test.ts"],
  ["text output passes terminal escapes through", "packages/cli/src/bin.ts", 'const printable = (s: string) => s.replace(/[\\u0000-\\u0008\\u000b-\\u001f\\u007f-\\u009f\\u061c\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069]/g, "");', "const printable = (s: string) => s;", "test/cli-safety.test.ts"],
  ["upsert updates the first of several matches", "packages/cli/src/bin.ts", "if (found.total > 1) {", "if (false) {", "test/cli.test.ts"],
  ["the landing loses its CSP", "site/src/worker.ts", `  "content-security-policy": "default-src 'none'; style-src 'self'; img-src 'self'; media-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",\n`, "", "test/site.test.ts"],
  ["the landing preview is indexable", "site/src/worker.ts", 'if (url.hostname !== site.hostname) res.headers.set("x-robots-tag", "noindex");', 'if (false) res.headers.set("x-robots-tag", "noindex");', "test/site.test.ts"],
  ["the landing loses HSTS", "site/src/worker.ts", '"strict-transport-security": "max-age=31536000; includeSubDomains",', "", "test/site.test.ts"],
  ["a visitor off the Allowlist gets a not-found unlike a Viewer's", "src/index.ts", 'if (!signedIn) return notFound(cfg.language, { home: "viewer" });', 'if (!signedIn) return notFound(cfg.language, { home: "author" });', "test/viewer.test.ts"],
  ["pages allow any inline style", "src/pages.ts", "style-src 'sha256-${await styleHash()}'", "style-src 'unsafe-inline'", "test/viewer.test.ts"],
  ["an unknown page language is accepted", "src/config.ts", '  if (language !== "en" && language !== "pt-BR") return null;\n', "", "test/language.test.ts"],
  ["anyone signed in can erase a Share", "src/index.ts", "if (!isAuthor || req.method !== \"POST\") return lost();\n    const again", "if (req.method !== \"POST\") return lost();\n    const again", "test/erase.test.ts"],
  ["erasing answers a GET", "src/index.ts", "if (!isAuthor || req.method !== \"POST\") return lost();\n    const again", "if (!isAuthor) return lost();\n    const again", "test/erase.test.ts"],
  ["erasing skips the Origin check", "src/index.ts", "    if (!sameOrigin(req, url)) return again(403, { error: \"refused\" });\n", "", "test/erase.test.ts"],
  ["the erase form takes any size", "src/index.ts", "    if (form === null) return again(413, { error: \"too-large\" });\n", "", "test/erase.test.ts"],
  ["erasing leaves the bodies to the hourly cleanup", "src/index.ts", "    ctx.waitUntil(store.eraseBodies(slug, target.keys).catch((e) => console.error(\"erase cleanup\", e, \"The hourly cleanup deletes these bodies instead.\")));\n", "", "test/erase.test.ts"],
  ["an erased Share keeps its Versions", "src/store.ts", "this.db.prepare(`DELETE FROM versions WHERE slug IN (${own})`)", "this.db.prepare(`DELETE FROM versions WHERE 0 AND slug IN (${own})`)", "test/erase.test.ts"],
  ["erasing reaches another Author's Versions", "src/store.ts", "const own = `SELECT slug FROM shares WHERE slug = ? AND author = ? AND ${NOT_REVOKED_SINCE}`;", "const own = `SELECT slug FROM shares WHERE slug = ? AND ? IS NOT NULL AND ${NOT_REVOKED_SINCE}`;", "test/erase.test.ts"],
  ["erasing reaches another Author's Share", "src/store.ts", "this.db.prepare(`DELETE FROM shares WHERE slug = ? AND author = ? AND ${NOT_REVOKED_SINCE}`).bind(slug, author, signedInAt),", "this.db.prepare(`DELETE FROM shares WHERE slug = ? AND ? IS NOT NULL AND ${NOT_REVOKED_SINCE}`).bind(slug, author, signedInAt),", "test/erase.test.ts"],
  ["a pre-revocation sign-in can erase a Share", "src/store.ts", "const own = `SELECT slug FROM shares WHERE slug = ? AND author = ? AND ${NOT_REVOKED_SINCE}`;", "const own = `SELECT slug FROM shares WHERE slug = ? AND author = ? AND (? IS NOT NULL)`;", "test/erase.test.ts"],
  ["a pre-revocation sign-in can delete the shares row on erase", "src/store.ts", "this.db.prepare(`DELETE FROM shares WHERE slug = ? AND author = ? AND ${NOT_REVOKED_SINCE}`).bind(slug, author, signedInAt),", "this.db.prepare(`DELETE FROM shares WHERE slug = ? AND author = ? AND (? IS NOT NULL)`).bind(slug, author, signedInAt),", "test/erase.test.ts"],
  ["every visitor sees the Erase control", "src/index.ts", "const erase = instanceSignIn && reader?.email === cfg.author;", "const erase = true;", "test/erase.test.ts"],
  ["the home's form erases without asking", "src/index.ts", "    if (fields.get(\"confirm\") !== \"1\") return again(200, { confirm: { slug, title: target.title } });\n", "", "test/erase.test.ts"],
  ["erasing keeps the legacy bodies", "src/store.ts", "      ...(legacy ? [this.db.prepare(`DELETE FROM versions_d1_legacy WHERE slug IN (${own})`).bind(slug, author, signedInAt)] : []),\n", "", "test/erase.test.ts"],
  ["erasing skips the R2 prefix sweep", "src/store.ts", "      for (const o of page.objects) found.set(o.key, Math.max(o.size, VERSION_FLOOR));\n", "", "test/erase.test.ts"],
  ["erasing sweeps every Share's bodies", "src/store.ts", "const page = await this.bodies.list({ prefix: `bodies/${slug}/`, cursor });", "const page = await this.bodies.list({ prefix: \"bodies/\", cursor });", "test/erase.test.ts"],
  ["the erase lookup ignores the Author", "src/store.ts", "ON v.slug = d.slug WHERE d.slug = ? AND d.author = ?\").bind(slug, author),", "ON v.slug = d.slug WHERE d.slug = ? AND ? IS NOT NULL\").bind(slug, author),", "test/erase.test.ts"],
  ["the home's erase question does not escape the title", "src/pages.ts", "<p>${t.eraseAsk(escapeHtml(note.confirm.title))} <code>", "<p>${t.eraseAsk(note.confirm.title)} <code>", "test/reviewer-erase.test.ts"],
  ["the Share page's erase question does not escape the title", "src/pages.ts", "<p>${t.eraseAsk(escapeHtml(d.title))}</p>", "<p>${t.eraseAsk(d.title)}</p>", "test/reviewer-erase.test.ts"],
  ["the erased note shows any text from the link", "src/index.ts", "const asked = isAuthor && erased !== null && SLUG.test(erased);", "const asked = isAuthor && erased !== null;", "test/reviewer-erase.test.ts"],
  ["a link makes the home say a live Share was erased", "src/index.ts", "asked && !target ? { erased } : undefined", "asked ? { erased } : undefined", "test/reviewer-erase.test.ts"],
  ["any www host redirects to the landing", "site/src/worker.ts", "if (url.hostname === `www.${site.hostname}`) {", 'if (url.hostname.startsWith("www.")) {', "test/site.test.ts"],
  ["omitted metadata overwrites a concurrent change", "src/store.ts", "COALESCE(?, tags)", "COALESCE(?, '{}')", "test/concurrent-fields.test.ts"],
  ["omitted description overwrites a concurrent change", "src/store.ts", "CASE WHEN ? = 1 THEN ? ELSE description END", "CASE WHEN ? = 1 THEN ? ELSE 'lost' END", "test/concurrent-fields.test.ts"],
  ["the CLI loses literal metadata keys", "packages/cli/src/files.ts", "const out: Record<string, string> = Object.create(null);", "const out: Record<string, string> = {};", "test/cli-metadata.test.ts"],
  ["the live benchmark sends a token over remote HTTP", "scripts/bench.ts", 'if (target.protocol !== "https:" && !(target.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(target.hostname))) {', "if (false) {", "test/reviewer-release-tools.test.ts"],
  ["bench and smoke follow an authenticated redirect", "scripts/lib.ts", "redirect: \"manual\", ", "", "test/reviewer-release-tools.test.ts"],
  ["the benchmark trusts an unsafe cleanup slug", "scripts/bench.ts", ' || !SLUG.test(value.slug)', "", "test/reviewer-release-tools.test.ts"],
  ["smoke trusts an unsafe cleanup slug", "scripts/smoke.mjs", "  must(typeof slug === \"string\" && /^[A-Za-z0-9]{12}$/.test(slug), \"publish: invalid slug in the created Share response\");\n", "", "test/reviewer-release-tools.test.ts"],
  ["a mutation timeout is mistaken for an assertion", "scripts/mutation-reporter.mjs", '  if (failed.some((t) => !t.errors.length || t.errors.some((e) => e.name !== "AssertionError"))) return broken("test timeout or runtime failure, not an assertion", failed);\n', "", "test/mutation-gate.test.ts"],
  ["the benchmark accepts credentials in its destination", "scripts/bench.ts", "target.username || target.password || ", "", "test/reviewer-release-tools.test.ts"],
  ["the benchmark accepts a destination path", "scripts/bench.ts", ' || target.pathname !== "/"', "", "test/reviewer-release-tools.test.ts"],
  ["the benchmark accepts a destination query", "scripts/bench.ts", "target.search || ", "", "test/reviewer-release-tools.test.ts"],
  ["the benchmark accepts a destination fragment", "scripts/bench.ts", "target.hash || ", "", "test/reviewer-release-tools.test.ts"],
  ["the benchmark accepts an unfinished load event", "scripts/bench.ts", "t.loadEventEnd <= t.startTime", "t.loadEventEnd < t.startTime", "test/reviewer-release-tools.test.ts"],
  ["the benchmark accepts out-of-order navigation timing", "scripts/bench.ts", " || t.loadEventEnd < t.responseStart", "", "test/reviewer-release-tools.test.ts"],
  ["the benchmark accepts a missing HTTP status", "scripts/bench.ts", "t.responseStatus < 100", "t.responseStatus < 0", "test/reviewer-release-tools.test.ts"],
  ["the benchmark measures a browser's slow first sandboxed loads", "scripts/bench.ts", "const WARMUP = 10;", "const WARMUP = 3;", "test/reviewer-release-tools.test.ts"],
  ["a mutation accepts an incomplete global teardown", "scripts/mutate.mjs", 'if (teardown \x21== "complete")', "if (false)", "test/mutation-gate.test.ts"],
  ["a mutation accepts a late runner close error", "scripts/mutation-reporter.mjs", '  if (stderr.trim()) return broken(`runner stderr must be diagnosed: ${stderr.trim().slice(0, 1000)}`);\n', "", "test/mutation-gate.test.ts"],
  ["site files lose the sandbox header", "src/index.ts", "const SITE_HEADERS = {\n  \"content-security-policy\": `sandbox ${SHARE_SANDBOX}; frame-ancestors 'self'`,", "const SITE_HEADERS = {\n  \"content-security-policy\": `frame-ancestors 'self'`,", "test/sites.test.ts"],
  ["site files send a referrer", "src/index.ts", '  "access-control-allow-origin": "*",\n  "referrer-policy": "no-referrer",\n', '  "access-control-allow-origin": "*",\n', "test/sites.test.ts"],
  ["errors under /f/ send a referrer", "src/index.ts", "  headers.set(\"referrer-policy\", \"no-referrer\");\n", "", "test/sites.test.ts"],
  ["a Gated site's files are served on /p/", "src/store.ts", "${live(\"d.\")} ${publicOnly ? \"AND d.public = 1\" : READER}`)\n      .bind(n, path, slug, author, ...(publicOnly ? [] : readerArgs(reader)))", "${live(\"d.\")} ${publicOnly ? \"\" : READER}`)\n      .bind(n, path, slug, author, ...(publicOnly ? [] : readerArgs(reader)))", "test/sites.test.ts"],
  ["a deleted Share's site files stay readable", "src/store.ts", "AND ${live(\"d.\")} ${publicOnly ? \"AND d.public = 1\" : READER}`)\n      .bind(n, path, slug, author, ...(publicOnly ? [] : readerArgs(reader)))", "${publicOnly ? \"AND d.public = 1\" : READER}`)\n      .bind(n, path, slug, author, ...(publicOnly ? [] : readerArgs(reader)))", "test/sites.test.ts"],
  ["an expired ticket still opens files", "src/index.ts", "  if (t.exp <= now) {", "  if (false) {", "test/sites.test.ts"],
  ["a ticket outlives its person's place on the Allowlist", "src/index.ts", "own && !member ? null : { t, reader: { email, member } }", "{ t, reader: { email, member: true } }", "test/sites.test.ts"],
  ["a ticket opens another Version", "src/index.ts", "serveSiteFile(env, cfg, t.slug, t.n, rest, false, reader)", "serveSiteFile(env, cfg, t.slug, 1, rest, false, reader)", "test/sites.test.ts"],
  ["pdf export drops the sandbox header", "src/index.ts", "const PRINT_HEADERS = {\n  \"content-security-policy\": `sandbox ${SHARE_SANDBOX} allow-modals; frame-ancestors 'none'`,", "const PRINT_HEADERS = {\n  \"content-security-policy\": \"frame-ancestors 'none'\",", "test/pdf-export.test.ts"],
  ["pdf export allows framing", "src/index.ts", "const PRINT_HEADERS = {\n  \"content-security-policy\": `sandbox ${SHARE_SANDBOX} allow-modals; frame-ancestors 'none'`,", "const PRINT_HEADERS = {\n  \"content-security-policy\": `sandbox ${SHARE_SANDBOX} allow-modals; frame-ancestors *`,", "test/pdf-export.test.ts"],
  ["pdf export sends a referrer", "src/index.ts", "const PRINT_HEADERS = {\n  \"content-security-policy\": `sandbox ${SHARE_SANDBOX} allow-modals; frame-ancestors 'none'`,\n  \"referrer-policy\": \"no-referrer\",\n};", "const PRINT_HEADERS = {\n  \"content-security-policy\": `sandbox ${SHARE_SANDBOX} allow-modals; frame-ancestors 'none'`,\n};", "test/pdf-export.test.ts"],
  ["pdf export skips print helper injection", "src/index.ts", "return body === null ? null : text(200, withPrintHelper(body), \"text/html; charset=utf-8\", PRINT_HEADERS);", "return body === null ? null : text(200, body, \"text/html; charset=utf-8\", PRINT_HEADERS);", "test/pdf-export.test.ts"],
  ["site pdf export drops base href", "src/index.ts", "return baseHref === null ? null : text(200, withPrintHelper(doc, baseHref), \"text/html; charset=utf-8\", PRINT_HEADERS);", "return baseHref === null ? null : text(200, withPrintHelper(doc), \"text/html; charset=utf-8\", PRINT_HEADERS);", "test/pdf-export.test.ts"],
  ["erase drops persistent erase_sweeps ledger", "src/store.ts", "      this.db.prepare(`INSERT INTO erase_sweeps (slug, due_at) SELECT slug, ${CLOCK} FROM shares WHERE slug = ? AND author = ? AND ${NOT_REVOKED_SINCE}\n        ON CONFLICT (slug) DO UPDATE SET due_at = excluded.due_at`).bind(slug, author, signedInAt),\n", "", "test/erase.test.ts"],
  ["a ticket is not bound to its Instance", "src/ticket.ts", "`htmlgate ticket 1 ${aud}`", "`htmlgate ticket 1`", "test/sites.test.ts"],
  ["an encoded slash passes in a site's path", "src/zip.ts", "  if (decoded.some((p) => p.includes(\"/\"))) return null;\n", "", "test/sites.test.ts"],
  ["a zip may climb out with ..", "src/zip.ts", "s === \"\" || s === \".\" || s === \"..\"", "s === \"\" || s === \".\"", "test/zip.test.ts"],
  ["a zip may hold a symbolic link", "src/zip.ts", "if (type === S_IFLNK) throw", "if (false) throw", "test/zip.test.ts"],
  ["a zip's entries may overlap", "src/zip.ts", "if (byStart[i]!.start < byStart[i - 1]!.end) throw", "if (false) throw", "test/zip.test.ts"],
  ["a zip file's size is taken on trust", "src/zip.ts", "if (out !== e.size) throw invalid(", "if (false) throw invalid(", "test/zip.test.ts"],
  ["a zip file's checksum is ignored", "src/zip.ts", "if ((sum ^ 0xffffffff) >>> 0 !== crc) throw", "if (false) throw", "test/zip.test.ts"],
  ["a site file serves past its size", "src/zip.ts", "if (chunk.byteLength > left) {", "if (false) {", "test/zip.test.ts"],
  ["an Instance without a ticket key runs", "src/config.ts", "  if (!isTicketKey(ticketKey)) return null;\n", "", "test/config.test.ts"],
  ["the CLI publishes a folder's dotfiles", "packages/cli/src/files.ts", "entry.name.startsWith(\".\") || (dir === root", "(entry.name.startsWith(\".\") && entry.name !== \".fixture-note\") || (dir === root", "test/cli-site.test.ts"],
  ["an expired Share's body stays viewable", "src/store.ts", "${live(\"d.\")} ${publicOnly ? \"AND d.public = 1\" : READER}`)\n      .bind(n, slug, author, ...(publicOnly ? [] : readerArgs(reader)))", "d.deleted_at IS NULL ${publicOnly ? \"AND d.public = 1\" : READER}`)\n      .bind(n, slug, author, ...(publicOnly ? [] : readerArgs(reader)))", "test/expiry.test.ts"],
  ["an expired Share stays readable through the API", "src/store.ts", "WHERE d.slug = ? AND d.author = ? AND ${scope.sql} AND ${live(\"d.\")}`)\n      .bind(slug, author, ...scope.args)\n      .first<ShareRow>();", "WHERE d.slug = ? AND d.author = ? AND ${scope.sql} AND d.deleted_at IS NULL`)\n      .bind(slug, author, ...scope.args)\n      .first<ShareRow>();", "test/store-sites-expiry.test.ts"],
  ["an expired Share stays readable through the batched API read", "src/store.ts", "  async useTokenWithShare(digestOrLookup: string | TokenLookup, author: string, slug: string, now: number): Promise<{ token: TokenRow | null; share: ShareRow | null }> {\n    const lookup = asLookup(digestOrLookup);\n    const auth = scopedShareAuth(lookup, author, \"d.\");\n    const { token, extra } = await this.useTokenBatch(lookup, now, [\n      this.db.prepare(`SELECT ${SHARE_COLUMNS} FROM shares d LEFT JOIN tokens t ON t.id = d.changed_by\n        WHERE d.slug = ? AND d.author = ? AND ${live(\"d.\")} AND ${auth.sql}`)", "  async useTokenWithShare(digestOrLookup: string | TokenLookup, author: string, slug: string, now: number): Promise<{ token: TokenRow | null; share: ShareRow | null }> {\n    const lookup = asLookup(digestOrLookup);\n    const auth = scopedShareAuth(lookup, author, \"d.\");\n    const { token, extra } = await this.useTokenBatch(lookup, now, [\n      this.db.prepare(`SELECT ${SHARE_COLUMNS} FROM shares d LEFT JOIN tokens t ON t.id = d.changed_by\n        WHERE d.slug = ? AND d.author = ? AND d.deleted_at IS NULL AND ${auth.sql}`)", "test/expiry.test.ts"],
  ["an expired Share's version stays readable through the batched API read", "src/store.ts", "          FROM shares d LEFT JOIN versions v ON v.slug = d.slug AND v.n = ?\n          WHERE d.slug = ? AND d.author = ? AND ${live(\"d.\")} AND ${auth.sql}`)", "          FROM shares d LEFT JOIN versions v ON v.slug = d.slug AND v.n = ?\n          WHERE d.slug = ? AND d.author = ? AND d.deleted_at IS NULL AND ${auth.sql}`)", "test/expiry.test.ts"],
  ["an expiry date out of range is accepted", "src/api.ts", "at < now + MIN_EXPIRY_MS || at > now + maxMs", "false", "test/expiry.test.ts"],
  ["a publish re-checks liveness after its INSERT", "src/store.ts", "updated_at = ?, changed_by = ?, changed_at = MAX(?, changed_at + 1) WHERE slug = ? AND author = ? AND ${WROTE}`)", "updated_at = ?, changed_by = ?, changed_at = MAX(?, changed_at + 1) WHERE slug = ? AND author = ? AND ${live()} AND ${WROTE}`)", "test/store-sites-expiry.test.ts"],
  ["expiry cleanup deletes Versions without queuing their bodies", "src/store.ts", "      this.db.prepare(`INSERT INTO trash (body_key, size, due_at, nonce) SELECT body_key, MAX(size, ${VERSION_FLOOR}), ?, ${TRASH_NONCE} FROM versions WHERE slug IN (${due}) ON CONFLICT (body_key) DO NOTHING`).bind(now, now, CLEANUP_BATCH),\n", "", "test/store-sites-expiry.test.ts"],
  ["an expired Share can still be made public", "src/store.ts", "UPDATE shares SET public = ?1, read_scope = CASE WHEN ?1 THEN NULL ELSE read_scope END,\n        recipient_emails = CASE WHEN ?1 THEN '[]' ELSE recipient_emails END, changed_by = ?, changed_at = MAX(?, changed_at + 1)\n        WHERE slug = ? AND author = ? AND (? IS NULL OR ? > ${CLOCK}) AND ${live()} AND ${LIVE_TOKEN} RETURNING ${SHARE_RETURNING}`)", "UPDATE shares SET public = ?1, read_scope = CASE WHEN ?1 THEN NULL ELSE read_scope END,\n        recipient_emails = CASE WHEN ?1 THEN '[]' ELSE recipient_emails END, changed_by = ?, changed_at = MAX(?, changed_at + 1)\n        WHERE slug = ? AND author = ? AND (? IS NULL OR ? > ${CLOCK}) AND deleted_at IS NULL AND ${LIVE_TOKEN} RETURNING ${SHARE_RETURNING}`)", "test/store-sites-expiry.test.ts"],
  ["an expired Share's fields still change", "src/store.ts", "updated_at = ?, changed_by = ?, changed_at = MAX(?, changed_at + 1) WHERE slug = ? AND author = ? AND ${scope.sql} AND (? IS NULL OR ? > ${CLOCK}) AND ${PUBLIC_WRITE_GUARD} AND ${live()} AND ${LIVE_TOKEN} RETURNING ${SHARE_RETURNING}`)\n      .bind(title ?? null, description !== undefined ? 1 : 0, description ?? null, tags ?? null,\n        set,", "updated_at = ?, changed_by = ?, changed_at = MAX(?, changed_at + 1) WHERE slug = ? AND author = ? AND ${scope.sql} AND (? IS NULL OR ? > ${CLOCK}) AND ${PUBLIC_WRITE_GUARD} AND deleted_at IS NULL AND ${LIVE_TOKEN} RETURNING ${SHARE_RETURNING}`)\n      .bind(title ?? null, description !== undefined ? 1 : 0, description ?? null, tags ?? null,\n        set,", "test/store-sites-expiry.test.ts"],
  ["an expired Share is still listed", "src/store.ts", "const where = [\"d.author = ?\", live(\"d.\")];", "const where = [\"d.author = ?\", \"d.deleted_at IS NULL\"];", "test/expiry.test.ts"],
  ["an expired ticket's navigation is not sent back through the gate", "src/index.ts", "    return redirect(`/s/${t.slug}`);", "    return notFound(cfg.language);", "test/sites.test.ts"],
  ["a zip may hide data after its directory", "src/zip.ts", "  if (cdStart + cdSize < eocd) throw invalid(", "  if (false) throw invalid(", "test/zip.test.ts"],
  ["an encrypted zip entry is accepted", "src/zip.ts", "    if (flags & 0x41) throw invalid(", "    if (false) throw invalid(", "test/zip.test.ts"],
  ["a zip's local header may disagree with its directory", "src/zip.ts", "    if (u16(start + 8) !== method || localName.length !== nameBytes.length || !localName.every((b, k) => b === nameBytes[k])) {", "    if (false) {", "test/zip.test.ts"],
  ["a zip may hold one path twice", "src/zip.ts", "    if (seen.has(e.path)) throw invalid(", "    if (false) throw invalid(", "test/zip.test.ts"],
  ["a site may hold more than 1,000 files", "src/zip.ts", "  if (files.length > SITE_LIMITS.files) throw tooLarge(", "  if (false) throw tooLarge(", "test/zip.test.ts"],
  ["a site's file may pass 5 MiB", "src/zip.ts", "    if (e.size > SITE_LIMITS.fileBytes) throw tooLarge(", "    if (false) throw tooLarge(", "test/zip.test.ts"],
  ["a site may pass 25 MiB unzipped", "src/zip.ts", "  if (total > SITE_LIMITS.totalBytes) throw tooLarge(", "  if (false) throw tooLarge(", "test/zip.test.ts"],
  ["a zip path may hold a backslash", "src/zip.ts", "  if (path.includes(\"\\\\\")) throw invalid(", "  if (false) throw invalid(", "test/zip.test.ts"],
  ["a site's zip download loses its CSP", "src/api.ts", "    \"content-security-policy\": \"default-src 'none'; frame-ancestors 'none'\",\n    \"content-disposition\"", "    \"content-disposition\"", "test/sites.test.ts"],
  ["an expired Share stays on the Author's home", "src/store.ts", "WHERE d.author = ?1 AND ${live(\"d.\")} ORDER BY d.updated_at DESC, d.slug LIMIT ?2\n        )", "WHERE d.author = ?1 AND d.deleted_at IS NULL ORDER BY d.updated_at DESC, d.slug LIMIT ?2\n        )", "test/store-sites-expiry.test.ts"],
  ["Homebrew accepts a CLI version mismatch", "scripts/cli-install.mjs", "if (actual !== version) throw new Error(`CLI version mismatch:", "if (false) throw new Error(`CLI version mismatch:", "test/cli-brew.test.ts"],
  ["Homebrew installs without refreshing its tap", "scripts/cli-install.mjs", '    command("git", ["-C", repository, "fetch", "--tags", "--prune", "origin"]);', '', "test/cli-brew.test.ts"],
  ["Homebrew installs when brew is absent", "scripts/cli-install.mjs", "if (available.error || available.status !== 0) {", "if (false) {", "test/cli-brew.test.ts"],
  ["Homebrew installs without the release tag in its tap", "scripts/cli-install.mjs", '      command("git", ["-C", repository, "rev-parse", "--verify", "--quiet", `refs/tags/${tag}^{commit}`]);', '', "test/cli-brew.test.ts"],
  ["Homebrew accepts a formula/archive candidate mismatch", "scripts/cli-install.mjs", "if (!archive.equals(expectedArchive) || source !== selectedSource || verified.version !== version) {", "if (false) {", "test/cli-brew.test.ts"],
  ["an Instance without its write limit takes changes", "src/api.ts", "if (!env.WRITE_LIMIT) res = fail(", "if (!env.WRITE_LIMIT) return answer(); if (!env.WRITE_LIMIT) res = fail(", "test/launch-audit.test.ts"],
  ["a request of fields alone may be as large as a page", "src/api.ts", "fieldsOnly ? MAX_FIELDS_BYTES : MAX_REQUEST_BYTES", "MAX_REQUEST_BYTES", "test/launch-audit.test.ts"],
  ["a failed purge stops the trash from being emptied", "src/index.ts", "        failures.push(e);\n", "        throw e;\n", "test/launch-audit.test.ts"],
  ["a sign-in failure logs the token", "src/access.ts", "\"Nobody can sign in until the team's keys can be read.\");", "token);", "test/launch-audit.test.ts"],
  ["setup deploys uncommitted source", "scripts/setup.mjs", "  if (dirty) throw new Error(", "  if (false) throw new Error(", "test/launch-audit.test.ts"],
  ["the visibility switch takes unknown fields", "src/api.ts", "Object.keys(body).length !== 1", "false", "test/redteam.test.ts"],
  ["the landing cannot play its own video", "site/src/worker.ts", `media-src 'self'; `, "", "test/site.test.ts"],
  ["ZIP publishing loses literal metadata keys","src/api.ts","const metadata: Record<string, string> = Object.create(null);","const metadata: Record<string, string> = {};","test/sites.test.ts"],
  ["ZIP publishing ignores an unknown prototype field","src/api.ts","const out: Record<string, unknown> = Object.create(null);","const out: Record<string, unknown> = {};","test/sites.test.ts"],
  ["setup skips ownership before remote writes","scripts/setup.mjs","const owned = checkOwnership(inst, db, listWorkers(cf), applications);","const owned = { worker: listWorkers(cf).find((w) => w.name === inst.name), app: applications.find((a) => a.name === `htmlgate: ${inst.name}`) };","test/setup-ownership.test.ts"],
  ["setup accepts a foreign Access destination","scripts/setup.mjs","throw new Error(\"Access application does not uniquely belong to this Instance's Worker.\");","void 0;","test/setup-ownership.test.ts"],
  ["setup ignores active storage bindings","scripts/setup.mjs","throw new Error(\"Active Worker bindings do not belong to this Instance.\");","void 0;","test/setup-ownership.test.ts"],
  ["setup inspects only one traffic-serving version","scripts/setup.mjs","for (const version of versions.filter((v) => v.percentage > 0)) {","for (const version of versions.filter((v) => v.percentage > 0).slice(0, 1)) {","test/setup-ownership.test.ts"],
  ["setup adopts an unmarked or open bootstrap","scripts/setup.mjs","throw new Error(\"Worker is not a marked closed htmlgate bootstrap; cannot establish Instance ownership.\");","void 0;","test/setup-ownership.test.ts"],
  ["setup omits the bootstrap marker","scripts/setup.mjs","vars: { ...vars, HTMLGATE_INSTANCE: inst.name },","vars,","test/setup-ownership.test.ts"],
  ["setup accepts an incomplete active deployment","scripts/setup.mjs","throw new Error(\"Missing or malformed active deployment; cannot establish Instance ownership.\");","void 0;","test/setup-ownership.test.ts"],
  ["setup reads only the first Access application page","scripts/setup.mjs","if (!batch.length) return all;","if (batch.length >= 0) return all.concat(batch);","test/setup-ownership.test.ts"],
  ["setup reuses a public managed bucket domain","scripts/setup.mjs","managed?.enabled !== false","false","test/setup-ownership.test.ts"],
  ["setup reuses public or unknown custom bucket domains","scripts/setup.mjs","!Array.isArray(custom?.domains) || custom.domains.some((d) => !d || d.enabled !== false)","false","test/setup-ownership.test.ts"],
  ["smoke accepts a cleartext Access redirect","scripts/smoke.mjs","to?.protocol === \"https:\"","true","test/reviewer-release-tools.test.ts"],
  ["smoke accepts Access text outside the team hostname","scripts/smoke.mjs","/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.cloudflareaccess\\.com$/.test(to.hostname)","true","test/reviewer-release-tools.test.ts"],
  ["smoke accepts credentials or a port in an Access redirect","scripts/smoke.mjs","&& !to.username && !to.password && !to.port","","test/reviewer-release-tools.test.ts"],
  ["smoke leaves fetch and body reads unbounded", "scripts/lib.ts", ", signal: init.signal ?? AbortSignal.timeout(ms) }", " }", "test/reviewer-release-tools.test.ts"],
  ["the mutation reporter certifies mixed skipped controls","scripts/mutation-reporter.mjs","typeof t.name !== \"string\" || ![\"passed\", \"failed\"].includes(t.state)","typeof t.name !== \"string\" || ![\"passed\", \"failed\", \"skipped\"].includes(t.state)","test/mutation-gate.test.ts"],
  ["setup creates a database before R2 safety discovery","scripts/setup.mjs","  step(\"finding or creating the R2 bucket\");","  if (freshDb) sh(WRANGLER, [\"d1\", \"create\", dbName]);\n  step(\"finding or creating the R2 bucket\");","test/setup-ownership.test.ts"],
  ["setup ignores malformed competing Access destinations","scripts/setup.mjs","if (!validDestinations) throw new Error(\"Malformed Access destinations; cannot establish Instance ownership.\");","if (false) throw new Error(\"Malformed Access destinations; cannot establish Instance ownership.\");","test/setup-ownership.test.ts"],
  ["setup reads only the first R2 bucket page","scripts/setup.mjs","if (!buckets.length) return all;","return all.concat(buckets);","test/setup-ownership.test.ts"],
  ["setup accepts non-advancing or duplicate R2 bucket names","scripts/setup.mjs","if (bucket.name <= after) throw new Error(\"R2 bucket names are ambiguous or not advancing.\");","if (false) throw new Error(\"R2 bucket names are ambiguous or not advancing.\");","test/setup-ownership.test.ts"],
  ["Homebrew accepts corrupted source archive bytes","scripts/cli-archive.mjs","if (digest(archive) !== metadata.sha256) throw new Error(","if (false) throw new Error(","test/cli-brew.test.ts"],
  ["Homebrew accepts stale source archive inputs","scripts/cli-archive.mjs","if (!archive.equals(buildArchive(join(root, \"packages/cli\")))) throw new Error(","if (false) throw new Error(","test/cli-brew.test.ts"],
  ["Homebrew accepts an old or unlinked rebuild receipt","scripts/cli-install.mjs","if (info?.full_name !== FORMULA || info.linked_keg !== expectedVersion ||\n        !Array.isArray(info.installed) || !info.installed.some((entry) => entry.version === expectedVersion)) {","if (false) {","test/cli-brew.test.ts"],
  ["Homebrew accepts stale installed artifact bytes","scripts/cli-install.mjs","        throw new Error(`Installed artifact mismatch: ${name}`);","","test/cli-brew.test.ts"],
  ["Homebrew accepts a release tag with different candidate inputs","scripts/cli-install.mjs","      command(\"git\", [\"-C\", repository, \"diff\", \"--exit-code\", `refs/tags/${tag}^{commit}`, \"--\",\n        \"Formula/htmlgate.rb\", `Formula/sources/${verified.archive}`, ...CLI_INPUTS.map((name) => `packages/cli/${name}`)]);","","test/cli-brew.test.ts"],
  ["Homebrew accepts duplicate formula metadata","scripts/cli-archive.mjs","if (lines.length !== 1 || declarations !== expected) throw new Error(","if (false) throw new Error(","test/cli-brew.test.ts"],
  ["setup accepts a project inside another Git checkout","scripts/setup.mjs","if (realpathSync(root) !== realpathSync(ROOT)) {","if (false) {","test/reviewer-launch-audit-docs.test.ts"],
  ["a Viewer reads the page counts","src/index.ts",'  if (path === "/metrics") {\n    if (!isAuthor) return lost();','  if (path === "/metrics") {',"test/metrics.test.ts"],
  ["raw bytes count as a view","src/index.ts",'  if (raw || res.status !== 200) return res;','  if (res.status !== 200) return res;',"test/metrics.test.ts"],
  ["a prefetch counts as a view","src/index.ts",'  if (req.headers.get("sec-fetch-dest") !== "document" || req.headers.has("sec-purpose")) return res;','  if (req.headers.get("sec-fetch-dest") !== "document") return res;',"test/metrics.test.ts"],
  ["a count outlives the Share it belongs to","src/store.ts",'        WHERE EXISTS (SELECT 1 FROM shares WHERE slug = ?1 AND ${live()})','        WHERE 1',"test/store-sites-expiry.test.ts"],
  ["a Gated Share's link unfurls too","src/pages.ts",'prefix === "p" && d.public === 1 && origin !== ""','origin !== ""',"test/social.test.ts"],
  ["the card image ignores the Share's visibility","src/index.ts",'const share = await new Store(env.DB, env.BODIES).viewableVersion(cfg.author, card[1]!, true, null);','const share = await new Store(env.DB, env.BODIES).viewableVersion(cfg.author, card[1]!, false, null, { email: cfg.author, member: true });',"test/social.test.ts"],
  ["robots.txt opens the whole Instance","src/index.ts",'const ROBOTS = "User-agent: *\\nAllow: /p/\\nDisallow: /\\n";','const ROBOTS = "User-agent: *\\nAllow: /\\n";',"test/api.test.ts"],
  ["the robots application gates robots.txt","scripts/setup.mjs",'policies: [{ name: `htmlgate: ${inst.name} robots bypass`, decision: "bypass", include: [{ everyone: {} }] }],','policies: [{ name: `htmlgate: ${inst.name} robots bypass`, decision: "allow", include: [{ everyone: {} }] }],',"test/operator.test.ts"],
  ["an expired Share keeps its counts","src/store.ts",'      this.db.prepare(`DELETE FROM share_views WHERE slug IN (${due})`).bind(now, CLEANUP_BATCH),\n      this.db.prepare(`DELETE FROM versions WHERE slug IN (${due})`).bind(now, CLEANUP_BATCH),','      this.db.prepare(`DELETE FROM versions WHERE slug IN (${due})`).bind(now, CLEANUP_BATCH),\n      this.db.prepare(`DELETE FROM share_views WHERE slug IN (${due})`).bind(now, CLEANUP_BATCH),',"test/store-sites-expiry.test.ts"],
  ["anonymous views skip the view limit","src/index.ts","    if (!(await limit.limit({ key })).success) return;\n","","test/views-limit.test.ts"],
  ["the view limit ignores the address","src/index.ts","  const key = `${network(req.headers.get(\"cf-connecting-ip\") ?? \"\")} ${slug}`;","  const key = slug;","test/views-limit.test.ts"],
  ["the view limit ignores the Share","src/index.ts","  const key = `${network(req.headers.get(\"cf-connecting-ip\") ?? \"\")} ${slug}`;","  const key = network(req.headers.get(\"cf-connecting-ip\") ?? \"\");","test/views-limit.test.ts"],
  ["the cap forgets a stored site's index","src/store.ts","const COST = `MAX(size + LENGTH(CAST(COALESCE(files, '') AS BLOB)), ${VERSION_FLOOR})`;","const COST = `MAX(size, ${VERSION_FLOOR})`;","test/storage-cost.test.ts"],
  ["stored empty Versions count nothing","src/store.ts","const COST = `MAX(size + LENGTH(CAST(COALESCE(files, '') AS BLOB)), ${VERSION_FLOOR})`;","const COST = `(size + LENGTH(CAST(COALESCE(files, '') AS BLOB)))`;","test/storage-cost.test.ts"],
  ["a publish reserves room for its zip alone","src/store.ts","const costOf = (size: number, files: string | null) => Math.max(size + new TextEncoder().encode(files ?? \"\").length, VERSION_FLOOR);","const costOf = (size: number, files: string | null) => Math.max(size, VERSION_FLOOR);","test/storage-cost.test.ts"],
  ["an empty publish reserves no room","src/store.ts","const costOf = (size: number, files: string | null) => Math.max(size + new TextEncoder().encode(files ?? \"\").length, VERSION_FLOOR);","const costOf = (size: number, files: string | null) => size + new TextEncoder().encode(files ?? \"\").length;","test/storage-cost.test.ts"],
  ["revoke-all leaves Access sign-ins open","scripts/token.mjs","[[\"Account\", checkAccount], [\"Access sign-ins\", revokeSessions], [\"Tokens\", revokeTokens], [\"Ticket key\", rotateTicketKey]]","[[\"Account\", checkAccount], [\"Tokens\", revokeTokens], [\"Ticket key\", rotateTicketKey]]","test/token-revoke-all.test.ts"],
  ["the view limit keys IPv6 by full address","src/index.ts","  if (!address.includes(\":\")) return address;","  return address;","test/views-limit.test.ts"],
  ["revoke-all ends Access sign-ins last","scripts/token.mjs","[[\"Account\", checkAccount], [\"Access sign-ins\", revokeSessions], [\"Tokens\", revokeTokens], [\"Ticket key\", rotateTicketKey]]","[[\"Account\", checkAccount], [\"Tokens\", revokeTokens], [\"Ticket key\", rotateTicketKey], [\"Access sign-ins\", revokeSessions]]","test/token-revoke-all.test.ts"],
  ["revoke-all skips the account check","scripts/token.mjs","[[\"Account\", checkAccount], [\"Access sign-ins\", revokeSessions], [\"Tokens\", revokeTokens], [\"Ticket key\", rotateTicketKey]]","[[\"Access sign-ins\", revokeSessions], [\"Tokens\", revokeTokens], [\"Ticket key\", rotateTicketKey]]","test/token-revoke-all.test.ts"],
  ["revoke-all's account step checks nothing", "scripts/token.mjs", 'const accountId = checkSameAccount(wranglerWho(), cf("auth", "whoami"), process.env);', 'const accountId = "account-control";', "test/setup-ownership.test.ts"],
  ["setup adopts unknown bootstrap storage", "scripts/setup.mjs", "if ((db && !proof.databaseId) || (existingBucket && !proof.bucket)) {", "if (false) {", "test/setup-ownership.test.ts"],
  ["setup trusts a stale bootstrap receipt", "scripts/setup.mjs", "    if (receipt !== undefined) checkStorageProof(receipt, accountId, db, existingBucket, \"receipt\", inst.r2Jurisdiction);\n", "", "test/setup-ownership.test.ts"],
  ["revoke-all ignores the active Access audience", "scripts/token.mjs", "requireAppAudience: true, guestAudience:", "requireAppAudience: false, guestAudience:", "test/setup-ownership.test.ts"],
  ["single revocation reports unknown IDs as revoked", "scripts/token.mjs", 'else throw new Error(`No token ${arg} exists.`);', 'else console.log(`Token ${arg} revoked.`);', "test/workerd.test.ts"],
  ["Instance ownership ignores the bucket jurisdiction", "scripts/setup.mjs", 'jurisdiction === undefined || jurisdiction === "default";', 'true;', "test/setup-ownership.test.ts"],
  ["revoke-all accepts an unexpected Access acknowledgement", "scripts/token.mjs", "Object.keys(result).length !== 0", "result.success === false", "test/setup-ownership.test.ts"],
  ["revoke-all accepts a missing D1 change count", "scripts/token.mjs", "!Number.isSafeInteger(count) || count < 0", "false", "test/setup-ownership.test.ts"],
  ["a zip directory may carry compressed content", "src/zip.ts", "if (isDir && (size !== 0 || (csize !== 0 && !(method === 8 && csize === 2))))", "if (isDir && size !== 0)", "test/zip.test.ts"],
  ["skipped macOS zip entries bypass deflate verification", "src/zip.ts", "  const inflates: Found[] = [];\n  for (const e of found) {\n    if (!e.isDir || e.csize > 0) {", "  const inflates: Found[] = [];\n  for (const e of found) {\n    if (!e.skip && !e.isDir) {", "test/zip.test.ts"],
  ["a macOS zip symlink bypasses mode checks", "src/zip.ts", "    if (mode !== 0) {", "    if (false) {", "test/zip.test.ts"],
  ["a zip may prepend polyglot bytes before entry 0", "src/zip.ts", "if ((byStart.length === 0 ? cdStart : byStart[0]!.start) !== 0)", "if (false)", "test/zip.test.ts"],
  ["a zip may smuggle an Info-ZIP Unicode Path extra header", "src/zip.ts", "if (id === EXTRA_UNICODE_PATH)", "if (false)", "test/zip.test.ts"],
  ["MIME lookup uses a pollutable object prototype", "src/http.ts", "const TYPES: Record<string, string> = Object.assign(Object.create(null) as Record<string, string>, {", "const TYPES: Record<string, string> = Object.assign({}, {", "test/sites.test.ts"],
  ["responses lose Cross-Origin-Opener-Policy", "src/http.ts", '"cross-origin-opener-policy": "same-origin",', "", "test/viewer.test.ts"],
  ["pages lose X-Frame-Options", "src/index.ts", '{ "content-security-policy": p.csp, "x-frame-options": "DENY" }', '{ "content-security-policy": p.csp }', "test/viewer.test.ts"],
  ["deeply nested JSON skips shape validation", "src/api.ts", "  checkJsonShape(raw, maxStruct);\n", "", "test/api.test.ts"],
  ["the CLI reads a symlinked project config", "packages/cli/src/config.ts", "  await refuseLink(dirname(path));\n  await refuseLink(path);\n", "", "test/cli-safety.test.ts"],
  ["expired trash rows drop VERSION_FLOOR in quota calculation", "src/store.ts", "COALESCE(SUM(CASE WHEN body_key LIKE 'blobs/%' THEN size ELSE MAX(size, ${VERSION_FLOOR}) END), 0) FROM trash", "COALESCE(SUM(size), 0) FROM trash", "test/storage-cost.test.ts"],
  ["a revoked token's new Share still lands", "src/store.ts", "WHERE (? IS NULL OR ? > ${CLOCK}) AND ${RESERVED} AND ${LIVE_TOKEN}${pk.fence}`)", "WHERE (? IS NULL OR ? > ${CLOCK}) AND ${RESERVED} AND (? IS NOT NULL)${pk.fence}`)", "test/revoke-in-flight.test.ts"],
  ["a revoked token's new Version still lands", "src/store.ts", "AND ${live()} AND ${RESERVED} AND ${LIVE_TOKEN}`)", "AND ${live()} AND ${RESERVED} AND (? IS NOT NULL)`)", "test/revoke-in-flight.test.ts"],
  ["a revoked token's field change still lands", "src/store.ts", "changed_at = MAX(?, changed_at + 1) WHERE slug = ? AND author = ? AND ${scope.sql} AND (? IS NULL OR ? > ${CLOCK}) AND ${PUBLIC_WRITE_GUARD} AND ${live()} AND ${LIVE_TOKEN} RETURNING ${SHARE_RETURNING}`)", "changed_at = MAX(?, changed_at + 1) WHERE slug = ? AND author = ? AND ${scope.sql} AND (? IS NULL OR ? > ${CLOCK}) AND ${PUBLIC_WRITE_GUARD} AND ${live()} AND (? IS NOT NULL) RETURNING ${SHARE_RETURNING}`)", "test/revoke-in-flight.test.ts"],
  ["a revoked token's visibility change still lands", "src/store.ts", "${LIVE_TOKEN} RETURNING ${SHARE_RETURNING}`)\n      .bind(value ? 1 : 0", "(? IS NOT NULL) RETURNING ${SHARE_RETURNING}`)\n      .bind(value ? 1 : 0", "test/revoke-in-flight.test.ts"],
  ["a revoked token's delete still lands", "src/store.ts", "${LIVE_TOKEN}`)\n      .bind(now, tokenId, now, slug", "(? IS NOT NULL)`)\n      .bind(now, tokenId, now, slug", "test/revoke-in-flight.test.ts"],
  ["a sign-in from before revoke-all still mints a token", "src/store.ts", "SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${NOT_REVOKED_SINCE}`)", "SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE (? IS NOT NULL)`)", "test/revoke-in-flight.test.ts"],
  ["revoke-all records its time after revoking the tokens", "scripts/token.mjs", "    `INSERT INTO revocations (id, at) VALUES (1, ${CLOCK}) ON CONFLICT (id) DO UPDATE SET at = MAX(at, excluded.at)`,\n    `UPDATE tokens SET revoked_at = ${now} WHERE revoked_at IS NULL`,", "    `UPDATE tokens SET revoked_at = ${now} WHERE revoked_at IS NULL`,\n    `INSERT INTO revocations (id, at) VALUES (1, ${CLOCK}) ON CONFLICT (id) DO UPDATE SET at = MAX(at, excluded.at)`,", "test/revoke-in-flight.test.ts"],
  ["revoke-all never records its time on the deployed database", "scripts/token.mjs", "          d1(marker, inst, flags, targetConfig);\n", "", "test/setup-ownership.test.ts"],
  ["a sign-in without an issue time mints a token before any revoke-all", "src/store.ts", "if (signedInAt <= 0) return false;", "", "test/revoke-in-flight.test.ts"],
  ["setup accepts a configured email whose non-ASCII capital orphans its 0.1.24 rows", "scripts/setup.mjs", "if (folded !== folded.toLowerCase()) throw", "if (false) throw", "test/operator.test.ts"],
  ["a failed local revoke-all's retry targets the deployed Instance", "scripts/token.mjs", '${local ? ` --local --persist-to ${quote(persistTo)}` : ""}', "", "test/token-revoke-all.test.ts"],
  ["revoke-all trusts a new ticket key while an old version stays deployed", "scripts/token.mjs", "if (trigger !== \"secret\" || after.length !== 1 || after[0].percentage !== 100 || before.has(after[0].version_id)) {", "if (false) {", "test/setup-ownership.test.ts"],
  ["revoke-all trusts a rollout that races the new ticket key", "scripts/token.mjs", "if (trigger !== \"secret\" || after.length", "if (after.length", "test/setup-ownership.test.ts"],
  ["setup runs a cf found on PATH", "scripts/setup.mjs", "JSON.parse(sh(CF, cfArgs(args)))", "JSON.parse(sh(\"cf\", cfArgs(args)))", "test/setup-ownership.test.ts"],
  ["setup creates its storage with a cf found on PATH", "scripts/setup.mjs", "const out = sh(CF, [...args, \"--name\", name]);", "const out = sh(\"cf\", [...args, \"--name\", name]);", "test/setup-ownership.test.ts"],
  ["revoke-all trusts a new ticket key beside another deployed version", "scripts/token.mjs", "|| after.length !== 1 ||", "||", "test/setup-ownership.test.ts"],
  ["revoke-all trusts a new ticket key serving part of the traffic", "scripts/token.mjs", "|| after[0].percentage !== 100 ||", "||", "test/setup-ownership.test.ts"],
  ["revoke-all trusts a version from before the new ticket key", "scripts/token.mjs", " || before.has(after[0].version_id)) {", ") {", "test/setup-ownership.test.ts"],
  ["a sign-in email folds Unicode onto an Allowlisted address", "src/email.ts", "raw.replace(/^[ \\t]+|[ \\t]+$/g, \"\").replace(/[A-Z]/g, (letter) => letter.toLowerCase()) as Email", "raw.trim().toLowerCase() as Email", "test/reviewer-identity.test.ts"],
  ["a sign-in without an issue time counts as new", "src/access.ts", 'typeof payload.iat === "number" ? payload.iat * 1000 : 0', 'typeof payload.iat === "number" ? payload.iat * 1000 : Number.MAX_SAFE_INTEGER', "test/revoke-in-flight.test.ts"],
  ["a revoked token can still revoke another token", "src/store.ts", "AND (? IS NULL OR ${LIVE_TOKEN})", "AND (? IS NULL OR ? IS NOT NULL)", "test/revoke-in-flight.test.ts"],
  ["a failed write by a revoked token reports its cause", "src/api.ts", '  if (!live || (c.token.expiresAt !== null && c.token.expiresAt <= Date.now())) return fail(401, "unauthorized", "This token was revoked.");\n  return failure();', "  return failure();", "test/revoke-in-flight.test.ts"],
  ["an empty PATCH tells a live token whether the Share exists", "src/api.ts", '  if (Object.keys(f).length === 0) throw new HttpError(400, "invalid_arg", "PATCH needs title, description, metadata or expires_at.");\n  const out: { share?: ShareRow; tokenName: string } = { tokenName: token.name };\n', '  found(await store.share(cfg.author, slug));\n  if (Object.keys(f).length === 0) throw new HttpError(400, "invalid_arg", "PATCH needs title, description, metadata or expires_at.");\n  const out: { share?: ShareRow; tokenName: string } = { tokenName: token.name };\n', "test/revoke-in-flight.test.ts"],
  ["a revoked token's write reports its cause when the token check fails", "src/api.ts", 'if (live === null) return fail(503, "busy", "The Instance could not check this token. Try again.");', "if (live === null) return failure();", "test/revoke-in-flight.test.ts"],
  ["one long cell pads every row of the CLI table", "packages/cli/src/bin.ts", "Math.min((r[i] ?? \"\").length, MAX_COLUMN_WIDTH)", "(r[i] ?? \"\").length", "test/cli-safety.test.ts"],
  ["the CLI list keeps rows without a total cap", "packages/cli/src/bin.ts", "if (chars > MAX_LIST_CHARS) throw", "if (false) throw", "test/cli-safety.test.ts"],
  ["the CLI accepts nested Share metadata", "packages/cli/src/api.ts", "if (v.metadata !== undefined && !isStringRecord(v.metadata)) throw badShape(\"a Share\");", "", "test/cli-safety.test.ts"],
  ["dueNow skips refreshing the trash CAS nonce", "src/store.ts", "VALUES (?, ?, ${CLOCK}, ${TRASH_NONCE}) ON CONFLICT (body_key) DO UPDATE SET due_at = CASE WHEN trash.due_at <= excluded.due_at THEN MAX(trash.due_at + 1, excluded.due_at) ELSE excluded.due_at END, size = MAX(trash.size, excluded.size), nonce = excluded.nonce", "VALUES (?, ?, ${CLOCK}, ${TRASH_NONCE}) ON CONFLICT (body_key) DO UPDATE SET due_at = excluded.due_at, size = MAX(trash.size, excluded.size)", "test/formal-verification.test.ts"],
  ["setup gate redirect check accepts embedded userinfo", "scripts/setup.mjs", "  if (to.username || to.password) return false;\n", "", "test/operator.test.ts"],
  ["edge benchmark leaks rejected credential URLs in error messages", "scripts/perf/edge.mjs", 'if (u.username || u.password || u.search || u.hash) throw new Error("--base cannot carry credentials, query or fragment");', 'if (u.username || u.password || u.search || u.hash) throw new Error(`--base cannot carry credentials, query or fragment: ${rawUrl}`);', "test/operator.test.ts"],
  ["long UTF-8 site tickets fail on /f/", "src/index.ts", "const TICKET_FILE = /^\\/f\\/([A-Za-z0-9_-]{40,1536})\\/(.*)$/;", "const TICKET_FILE = /^\\/f\\/([A-Za-z0-9_-]{40,1024})\\/(.*)$/;", "test/security-28point.test.ts"],
  ["Store pagination allows overflowing OFFSET or unbounded LIMIT", "src/store.ts", "  return { limit: safeSize, offset: (safePage - 1) * safeSize };", "  return { limit: pageSize, offset: (page - 1) * pageSize };", "test/security-28point.test.ts"],
  ["UI settings API accepts unsafe >MAX_SAFE_INTEGER revision", "src/ui-api.ts", "  if (!Number.isSafeInteger(expectedRevision)) throw invalid(\"Invalid expectedRevision.\");\n", "", "test/security-28point.test.ts"],
  ["SSR settings form accepts unsafe >MAX_SAFE_INTEGER revision", "src/share-settings.ts", "  if (!/^[0-9]{1,16}$/.test(revision) || !Number.isSafeInteger(Number(revision))) return 400;", "  if (!/^[0-9]{1,16}$/.test(revision)) return 400;", "test/security-28point.test.ts"],
  ["non-finite signedInAt bypasses revocations fence on token mint", "src/store.ts", "    if (!Number.isFinite(signedInAt)) return false;\n    if (signedInAt <= 0) return false;", "    if (signedInAt <= 0) return false;", "test/security-28point.test.ts"],
  ["non-finite signedInAt bypasses revocations fence on share erase", "src/store.ts", '    if (!Number.isFinite(signedInAt) || signedInAt <= 0) return "stale-sign-in";', '    if (signedInAt <= 0) return "stale-sign-in";', "test/security-28point.test.ts"],
  ["maximum expiry days ceiling is ignored in the API", "src/api.ts", "const maxMs = maxDays !== undefined ? maxDays * DAY_MS : MAX_EXPIRY_MS;", "const maxMs = MAX_EXPIRY_MS;", "test/instance-policy.test.ts"],
  ["never expiry passes when maximum expiry days is set", "src/api.ts", "const badNull = at === null && maxDays !== undefined;", "const badNull = false;", "test/instance-policy.test.ts"],
  ["defaultVisibility private creates a gated Share instead", "src/api.ts", 'const readScope = cfg.defaultVisibility === "private" ? "private" : null;', "const readScope = null;", "test/instance-policy.test.ts"],
  ["store ignores default readScope on Share creation", "src/store.ts", ".bind(tokenId, slug, author, title, description, tags, readScope, now, now, tokenId, now, expiry.at, expiry.set ? 1 : 0, key)", ".bind(tokenId, slug, author, title, description, tags, null, now, now, tokenId, now, expiry.at, expiry.set ? 1 : 0, key)", "test/instance-policy.test.ts"],
  ["EXPIRY_DAYS above MAX_EXPIRY_DAYS is accepted", "src/config.ts", "if (maxExpiryDays !== undefined && (expiryDays === 0 || expiryDays > maxExpiryDays)) return null;", "if (false) return null;", "test/config.test.ts"],
  ["invalid DEFAULT_VISIBILITY is accepted", "src/config.ts", 'if (rawDefaultVis !== "gated" && rawDefaultVis !== "private") return null;', "if (false) return null;", "test/config.test.ts"],
  ["empty MAX_EXPIRY_DAYS silently disables ceiling", "src/config.ts", "if (env.MAX_EXPIRY_DAYS !== undefined) {", 'if (env.MAX_EXPIRY_DAYS !== undefined && env.MAX_EXPIRY_DAYS.trim() !== "") {', "test/config.test.ts"],
  ["empty DEFAULT_VISIBILITY silently falls back to gated", "src/config.ts", "if (env.DEFAULT_VISIBILITY !== undefined) {", 'if (env.DEFAULT_VISIBILITY !== undefined && env.DEFAULT_VISIBILITY.trim() !== "") {', "test/config.test.ts"],
  ["PUT without expires_at keeps legacy expiry above maxExpiryDays", "src/store.ts", "const expiryArgs = (e: Expiry) => [e.set ? 1 : 0, e.at, e.at, e.maxAt ?? null, e.maxAt ?? null, e.maxAt ?? null, e.set ? 1 : 0];", "const expiryArgs = (e: Expiry) => [e.set ? 1 : 0, e.at, e.at, null, null, null, e.set ? 1 : 0];", "test/instance-policy.test.ts"],
  ["PATCH without expires_at keeps legacy expiry above maxExpiryDays", "src/store.ts", "const cap = maxExpiryAt ?? null;", "const cap = null;", "test/instance-policy.test.ts"],
  ["a scoped token updates an already-Public Share without allowPublicWrite", "src/store.ts", "AND (public = 0 OR ?)", "AND (public = 0 OR ? IS NOT NULL)", "test/token-scopes.test.ts"],
  ["an expired token still passes auth", "src/store.ts", "const find = this.db.prepare(`SELECT ${cols} FROM tokens WHERE digest IN (?, ?) AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ${CLOCK})`).bind(bareDigest, scopedDigest);", "const find = this.db.prepare(`SELECT ${cols} FROM tokens WHERE digest IN (?, ?) AND revoked_at IS NULL`).bind(bareDigest, scopedDigest);", "test/token-scopes.test.ts"],
  ["an expired token still fails-open at commit", "src/store.ts", "const LIVE_TOKEN = `EXISTS (SELECT 1 FROM tokens WHERE id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ${CLOCK}))`;", "const LIVE_TOKEN = `EXISTS (SELECT 1 FROM tokens WHERE id = ? AND revoked_at IS NULL)`;", "test/token-scopes.test.ts"],
  ["a slug_writer token probes another Share's existence", "src/api.ts", "at[0] !== c.token.shareSlug) throw notFound();", "at[0] !== c.token.shareSlug) throw new HttpError(403, \"forbidden\", \"Denied.\");", "test/token-scopes.test.ts"],
  ["a capability chain skips Ed25519 link verification", "src/capability.ts", "if (!(await crypto.subtle.verify({ name: \"Ed25519\" }, currentPk, linkSig, msg))) return null;", "", "test/capability-tokens.test.ts"],
  ["a capability skips leaf signature verification", "src/capability.ts", "if (!(await crypto.subtle.verify({ name: \"Ed25519\" }, currentPk, parsed.sigBytes, terminalMsg))) return null;", "", "test/capability-tokens.test.ts"],
  ["raw delegatable capability key is accepted directly over HTTP", "src/capability.ts", "if (rawToken.startsWith(\"hgcap1d.\")) return { ok: false, delegatableRefused: true };", "", "test/capability-tokens.test.ts"],
  ["the CLI prints capability tokens unredacted", "packages/cli/src/bin.ts", ".replace(/hgcap1[dpb]\\.[A-Za-z0-9_.-]+/g, \"hgcap1…\")", "", "test/capability-tokens.test.ts"],
  ["putBlob accepts unverified SHA-256 bytes", "src/api.ts", "  if (actual !== sha256) {\n    throw new HttpError(400, \"sha256_mismatch\", \"Uploaded bytes do not match the requested SHA-256 digest.\");\n  }", "", "test/cas-blobs.test.ts"],
  ["publisher token bypasses anti-oracle scope in checkBlobs", "src/store.ts", "const query = scopeKey !== null", "const query = false", "test/cas-blobs.test.ts"],
  ["cloned Share skips gated read_scope and stays open to source public flag", "src/store.ts", "    return this.db.prepare(`INSERT INTO shares (created_by_token_id, slug, author, title, description, tags, public, read_scope, latest_version,\n        created_at, updated_at, changed_by, changed_at, expires_at, expiry_set) SELECT ?, ?, ?, ?, ?, ?, 0, ?, 1, ?, ?, ?, ?, ?, ? WHERE ${WROTE}`)", "    return this.db.prepare(`INSERT INTO shares (created_by_token_id, slug, author, title, description, tags, public, read_scope, latest_version,\n        created_at, updated_at, changed_by, changed_at, expires_at, expiry_set) SELECT ?, ?, ?, ?, ?, ?, 1, ?, 1, ?, ?, ?, ?, ?, ? WHERE ${WROTE}`)", "test/cas-blobs.test.ts"],
  ["addVersion ignores If-Match expectedVersion fence", "src/store.ts", "    return `WHERE slug = ? AND author = ? AND (? IS NULL OR latest_version = ?) AND ${scopeSql} AND (public = 0 OR ?) AND (? IS NULL OR ? > ${CLOCK})`;", "    return `WHERE slug = ? AND author = ? AND (? IS NULL OR 1 = ?) AND ${scopeSql} AND (public = 0 OR ?) AND (? IS NULL OR ? > ${CLOCK})`;", "test/named-keys-and-etag.test.ts"],
  ["by-key skips live check on share_keys resolution", "src/store.ts", "WHERE sk.author = ? AND sk.publish_key = ? AND ${live(\"d.\")}`)", "WHERE sk.author = ? AND sk.publish_key = ?`)", "test/named-keys-and-etag.test.ts"],
  ["X-Htmlgate-Meta smuggling bypasses public field check", "src/api.ts", "const f = parseFields(metaObj, [\"title\", \"description\", \"metadata\", \"expires_at\", \"provenance\"], policy);", "const f = metaObj as Fields;", "test/raw-html-and-inventory.test.ts"],
  ["contentDomain allows management routes", "src/index.ts", "  if (cfg.contentDomain && url.hostname.toLowerCase() === cfg.contentDomain) {\n    return handleContentDomain(req, env, ctx, cfg, url);\n  }", "", "test/content-domain-and-cache.test.ts"],
  ["contentDomain frame-ancestors drop primaryDomain", "src/index.ts", "  cfg.contentDomain && cfg.primaryDomain\n    ? { ...base, \"content-security-policy\": `${base[\"content-security-policy\"]} https://${cfg.primaryDomain}` }\n    : base;", "  base;", "test/content-domain-and-cache.test.ts"],
  ["BodyCache ignores BODY_CACHE_ENABLED flag", "src/index.ts", "const bodyCache = cfg.bodyCacheEnabled === true ? (ctx?.exports as ExportsWithCache | undefined)?.BodyCache : undefined;", "const bodyCache = (ctx?.exports as ExportsWithCache | undefined)?.BodyCache;", "test/content-domain-and-cache.test.ts"],
  ["eraseShare skips cache tag purge", "src/index.ts", "    purgeShareCache(ctx, slug, cfg.bodyCacheEnabled === true);\n    ctx.waitUntil(store.eraseBodies(slug, target.keys)", "    ctx.waitUntil(store.eraseBodies(slug, target.keys)", "test/content-domain-and-cache.test.ts"],
  ["publisher delegated to slug_writer drops ownerTokenOnly", "src/capability.ts", "  const ownerTokenOnly = parent.ownerTokenOnly || role === \"publisher\";", "  const ownerTokenOnly = false;", "test/capability-tokens.test.ts"],
  ["restricted token mounts out-of-scope CAS blob", "src/store.ts", "    const sql = `(SELECT COUNT(*) FROM blobs b JOIN json_each(?) j ON b.author = ? AND b.sha256 = json_extract(j.value, '$.s') AND b.r2_key = json_extract(j.value, '$.k') WHERE (b.ref_count > 0 OR EXISTS (SELECT 1 FROM trash t WHERE t.body_key = b.r2_key AND ${BLOB_LEASE}))${scopeFilter}) = ?`;\n    return [sql, [uniqueJson, author, ...scopeArgs, uniqueCount]];", "    const sql = `(SELECT COUNT(*) FROM blobs b JOIN json_each(?) j ON b.author = ? AND b.sha256 = json_extract(j.value, '$.s') AND b.r2_key = json_extract(j.value, '$.k') WHERE (b.ref_count > 0 OR EXISTS (SELECT 1 FROM trash t WHERE t.body_key = b.r2_key AND ${BLOB_LEASE}))) = ?`;\n    return [sql, [uniqueJson, author, uniqueCount]];", "test/cas-blobs.test.ts"],
  ["named-key If-Match accepts cross-slug bare version", "src/api.ts", "return im.tags.some((t) => t.version === currentVersion && (t.slug === slug || (!requireSlug && t.slug === null)));", "return im.tags.some((t) => t.version === currentVersion && (t.slug === slug || t.slug === null));", "test/named-keys-and-etag.test.ts"],
  ["scoped token stored with legacy bare digest", "src/store.ts", "if (!isRestrictedOrdinaryTokenScope(scope)) return digest;\n  return digest.startsWith(SCOPED_DIGEST_PREFIX) ? digest : `${SCOPED_DIGEST_PREFIX}${digest}`;", "return digest;", "test/token-scopes.test.ts"],
  ["a scoped token patches an already-Public Share without allowPublicWrite", "src/store.ts", "const PUBLIC_WRITE_GUARD = \"(public = 0 OR ? = 1)\";", "const PUBLIC_WRITE_GUARD = \"(public = 0 OR ? IS NOT NULL)\";", "test/token-scopes.test.ts"],
  ["past: a version commit no longer re-checks the token", "src/store.ts", "FROM shares ${this.versionTargetGuard(scope.sql)} AND ${live()} AND ${RESERVED} AND ${LIVE_TOKEN}`)", "FROM shares ${this.versionTargetGuard(scope.sql)} AND ${live()} AND ${RESERVED} AND (${LIVE_TOKEN} OR 1)`)", "test/past-bugs.test.ts"],
  ["past: publishing or unpublishing no longer re-checks the token", "src/store.ts", "WHERE slug = ? AND author = ? AND (? IS NULL OR ? > ${CLOCK}) AND ${live()} AND ${LIVE_TOKEN} RETURNING ${SHARE_RETURNING}`)\n      .bind(value ? 1 : 0", "WHERE slug = ? AND author = ? AND (? IS NULL OR ? > ${CLOCK}) AND ${live()} AND (${LIVE_TOKEN} OR 1) RETURNING ${SHARE_RETURNING}`)\n      .bind(value ? 1 : 0", "test/past-bugs.test.ts"],
  ["past: the cap is not checked", "src/store.ts", "+ ? <= ?`;", "+ ? * 0 <= ?`;", "test/past-bugs.test.ts"],
  ["past: expiry cleanup keeps the view counts", "src/store.ts", "      this.db.prepare(`DELETE FROM share_views WHERE slug IN (${due})`).bind(now, CLEANUP_BATCH),\n", "", "test/past-bugs.test.ts"],
  ["past: a signed-out visitor is served a Share that is not Public", "src/store.ts", "${publicOnly ? \"AND d.public = 1\" : READER}`)\n      .bind(n, slug, author", "${publicOnly ? \"\" : READER}`)\n      .bind(n, slug, author", "test/past-bugs.test.ts"],
  ["past: an email is folded beyond ASCII", "src/email.ts", ".replace(/[A-Z]/g, (letter) => letter.toLowerCase())", ".toLowerCase()", "test/past-bugs.test.ts"],
  ["past: a blank lifetime policy is ignored", "src/config.ts", "if (env.MAX_EXPIRY_DAYS !== undefined) {", "if (env.MAX_EXPIRY_DAYS?.trim()) {", "test/past-bugs.test.ts"],
  ["past: a write does not clamp an older expiry to the policy", "src/api.ts", "const maxAt = policy.maxExpiryDays !== undefined ? now + policy.maxExpiryDays * DAY_MS : undefined;", "const maxAt: number | undefined = undefined;", "test/past-bugs.test.ts"],
  ["past: an email with a control character is accepted", "src/api.ts", "if (!EMAIL.test(email) || /[\\p{Cc}\\p{Cf}]/u.test(email)) throw invalid();", "if (!EMAIL.test(email)) throw invalid();", "test/past-bugs.test.ts"],
  ["past: updated_at moves on any settings edit", "src/store.ts", "updated_at = CASE WHEN ? THEN ? ELSE updated_at END", "updated_at = CASE WHEN ? OR 1 THEN ? ELSE updated_at END", "test/past-bugs.test.ts"],
  ["past: the board searches the stored tags text", "src/store.ts", "EXISTS (SELECT 1 FROM json_each(d.tags) j WHERE LOWER(j.key) LIKE ? ESCAPE '\\\\' OR LOWER(CAST(j.value AS TEXT)) LIKE ? ESCAPE '\\\\'))", "LOWER(d.tags) LIKE ? ESCAPE '\\\\' OR LOWER(d.tags) LIKE ? ESCAPE '\\\\')", "test/past-bugs.test.ts"],
  ["past: a multi-byte email's ticket is refused", "src/ticket.ts", "const SEALED = /^[A-Za-z0-9_-]{40,1536}$/;", "const SEALED = /^[A-Za-z0-9_-]{40,1024}$/;", "test/past-bugs.test.ts"],
  ["past: a non-canonical spelling is a ticket key", "src/ticket.ts", "return TICKET_KEY_FORMAT.test(raw) && fromCanonicalBase64url(raw)?.length === 32;", "return TICKET_KEY_FORMAT.test(raw);", "test/past-bugs.test.ts"],
  ["past: a capped reader returns a body over the cap", "src/http.ts", "if (size > max) return null;", "if (size > max * 2) return null;", "test/past-bugs.test.ts"],
  ["past: a dotfile takes a content type from its name", "src/http.ts", "dot > slash + 1 ?", "dot > slash ?", "test/past-bugs.test.ts"],
  ["past: a list of entity tags is split at commas", "src/index.ts", "  if (list === \"*\" || list === etag) return true;\n", "  return list.split(\",\").some((t) => [etag, \"*\"].includes(t.trim().replace(/^W\\//, \"\")));\n", "test/past-bugs.test.ts"],
  ["past: the print tag lands inside a quoted attribute", "src/index.ts", "} else if (ch === '\"' || ch === \"'\") {\n      quote = ch;", "} else if (ch === \"`\") {\n      quote = ch;", "test/past-bugs.test.ts"],
  ["past: a zip may hide bytes between its entries", "src/zip.ts", "    if (byStart[i]!.start > byStart[i - 1]!.end) throw invalid(\"The zip has unreferenced data between its entries.\");\n", "", "test/past-bugs.test.ts"],
  ["past: a file that is also a folder is accepted", "src/zip.ts", "if (finalPaths.has(parent)) {", "if (false) {", "test/past-bugs.test.ts"],
  ["past: the wrapper folder counts against a path's length", "src/zip.ts", "const maxBytes = enforceLimit ? SITE_LIMITS.pathBytes : SITE_LIMITS.pathBytes * 2;", "const maxBytes = SITE_LIMITS.pathBytes;", "test/past-bugs.test.ts"],
  ["past: a request path is not normalized", "src/zip.ts", "const path = decoded.join(\"/\").normalize(\"NFC\");", "const path = decoded.join(\"/\");", "test/past-bugs.test.ts"],
  ["past: the CLI prints a server's control characters", "packages/cli/src/bin.ts", "const printable = (s: string) => s.replace(/[\\u0000-\\u0008\\u000b-\\u001f\\u007f-\\u009f\\u061c\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069]/g, \"\");", "const printable = (s: string) => s;", "test/past-bugs.test.ts"],
  ["past: a server's newline starts another line of CLI output", "packages/cli/src/bin.ts", "const cell = (s: string) => s.replace(/[\\t\\n]/g, \" \");", "const cell = (s: string) => s;", "test/past-bugs.test.ts"],
  ["past: an attenuation may outlive the link before it", "src/capability.ts", "    if (expiresAt !== null && link.exp > expiresAt) return null;\n    expiresAt = expiresAt === null ? link.exp : Math.min(expiresAt, link.exp);", "    expiresAt = link.exp;", "test/past-bugs.test.ts"],
  ["past: a stale lock is removed without a second look", "packages/cli/src/config.ts", "if ((await isAbandoned(lock)) && (await removeAbandoned(lock, claim))) continue;", "if (await isAbandoned(lock)) {\n        await unlink(lock).catch(() => {});\n        continue;\n      }", "test/cli-lock.test.ts"],
];

const USAGE = "Usage: node scripts/mutate.mjs [--check] [--only <text>] [--shard <index>/<total>] [--jobs <n>]";

/** Every argument is one of these, or nothing is read, copied or run. */
function options(args) {
  try {
    const string = { type: "string" };
    return parseArgs({ args, options: { check: { type: "boolean" }, only: string, shard: { type: "string", multiple: true }, jobs: string } }).values;
  } catch (e) {
    console.error(`${e.message}\n${USAGE}`);
    process.exit(2);
  }
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

function parseShard(given) {
  if (given === undefined) return null;
  if (given.length > 1) fail("Duplicate --shard flag.");
  const [raw] = given;
  const m = /^([1-9]\d*)\/([1-9]\d*)$/.exec(raw);
  if (!m) fail(`Invalid --shard "${raw}": expected <index>/<total> with positive integers.`);
  const index = Number(m[1]);
  const total = Number(m[2]);
  if (!Number.isSafeInteger(index) || !Number.isSafeInteger(total) || index > total) fail(`Invalid --shard "${raw}": index must be between 1 and ${total}.`);
  return { index, total };
}

const flags = options(process.argv.slice(2));
const shard = parseShard(flags.shard);
// Each job is a whole Vitest run, some with a browser or a `wrangler dev`: more than eight contend more than they help.
const jobs = Number(flags.jobs ?? Math.min(availableParallelism(), 8));
if (!Number.isSafeInteger(jobs) || jobs < 1) fail("Invalid --jobs: expected a positive integer.");

// Rough seconds of a test file's run, for balancing shards and starting the long ones first. Others are short.
const TEST_FILE_SECONDS = {};

const cost = (m) => (TEST_FILE_SECONDS[m[4]] ?? 1.5) + 2 + (m[1].startsWith("packages/cli/") ? 1 : 0);
const longestFirst = (list) => list.map((m, idx) => ({ m, idx, cost: cost(m) })).sort((a, b) => b.cost - a.cost || a.idx - b.idx);

function shardMutations(matched, total, index) {
  const bucketCount = Math.min(total, matched.length);
  if (bucketCount === 0 || index > bucketCount) return [];
  const buckets = Array.from({ length: bucketCount }, () => ({ load: 0, items: [] }));
  for (const entry of longestFirst(matched)) {
    let best = buckets[0];
    for (let i = 1; i < bucketCount; i++) {
      if (buckets[i].load < best.load) best = buckets[i];
    }
    best.items.push(entry);
    best.load += entry.cost;
  }
  return buckets[index - 1].items.sort((a, b) => a.idx - b.idx).map((e) => e.m);
}

const only = flags.only ?? "";
// A mutation of platform-specific code names its platform and runs only there.
const matched = MUTATIONS.filter(([name, , , , , platform = process.platform]) => name.includes(only) && platform === process.platform);
if (matched.length === 0) throw new Error(`No mutation name contains "${only}".`);
const chosen = shard ? shardMutations(matched, shard.total, shard.index) : matched;
if (shard) console.log(`Shard ${shard.index}/${shard.total}: ${chosen.length} of ${matched.length} mutations`);
if (chosen.length === 0) fail(`Shard ${shard ? `${shard.index}/${shard.total}` : "selection"} matched 0 mutations.`);

const anchors = (source, from) => source.split(from).length - 1;

if (flags.check) {
  let invalid = 0;
  for (const [name, file, from] of chosen) {
    const count = anchors(readFileSync(file, "utf8"), from);
    if (count !== 1) { console.log(`BROKEN  ${name}: anchor found ${count} times in ${file}`); invalid++; }
  }
  if (!invalid) console.log(`Verified ${chosen.length} unique mutation anchors without changing source.`);
  process.exit(invalid ? 1 : 0);
}

// The violation is planted in a throwaway copy, never in the tracked source. Each run of Vitest has its own process
// group, which a terminal's Ctrl-C does not reach, so however this process ends it takes those groups and its copies
// with it. Only SIGKILL gets past that: the next start removes what such a death left.
const HOME = join(".scratch/mutate");
const interrupt = new AbortController();
const running = new Set();
const copies = [];
const signalGroup = (child, signal) => { try { process.kill(-child.pid, signal); } catch {} };
const remove = (path) => rmSync(path, { recursive: true, force: true, maxRetries: 3 });
function cleanUp() {
  for (const child of running) signalGroup(child, "SIGKILL");
  for (const copy of copies) remove(copy);
  try { rmdirSync(HOME); } catch {}
}
function stop() {
  if (interrupt.signal.aborted) return;
  interrupt.abort();
  for (const child of running) signalGroup(child, "SIGINT");
  setTimeout(() => { for (const child of running) signalGroup(child, "SIGKILL"); }, 15_000).unref();
}
// An uncaught exception ends in "exit" too.
process.on("exit", cleanUp);
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, stop);
// A closed pipe (`| head`) is an error on the stream: nobody is listening, so stop.
for (const stream of [process.stdout, process.stderr]) stream.on("error", stop);

function removeAbandonedCopies() {
  if (!existsSync(HOME)) return;
  for (const name of readdirSync(HOME)) {
    const pid = Number(/^(\d+)-\d+$/.exec(name)?.[1]);
    try { if (pid) process.kill(pid, 0); } catch (e) { if (e.code === "ESRCH") remove(join(HOME, name)); }
  }
}

/** Runs a command in its own process group and answers as spawnSync would, without blocking the other jobs. */
function execute(command, args, cwd, env) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"], timeout: 600_000 });
    running.add(child);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout = (stdout + d).slice(-4000); });
    child.stderr.on("data", (d) => { stderr += d; });
    child.on("error", (error) => { running.delete(child); resolve({ status: null, signal: null, stdout, stderr: error.message }); });
    child.on("close", (status, signal) => {
      // Whatever the run left behind (a `wrangler dev`, a browser) goes with it.
      signalGroup(child, "SIGKILL");
      running.delete(child);
      resolve({ status, signal, stdout, stderr });
    });
  });
}

/** A copy of the files Git tracks or would add, as they are on disk now, with the dependencies of this checkout. */
function makeCopy(directory) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: "pipe", maxBuffer: 32 * 1024 * 1024 });
  const files = git(".", "ls-files", "-z", "--cached", "--others", "--exclude-standard").split("\0").filter(Boolean);
  rmSync(directory, { recursive: true, force: true });
  for (const file of new Set(files)) {
    if (!existsSync(file)) continue;
    mkdirSync(join(directory, dirname(file)), { recursive: true });
    copyFileSync(file, join(directory, file), constants.COPYFILE_FICLONE);
  }
  // A repository of its own, so a test that asks Git sees this copy and not the checkout around it.
  git(directory, "init", "-q");
  writeFileSync(join(directory, ".git/info/exclude"), "node_modules\n");
  git(directory, "add", "-A");
  git(directory, "-c", "user.name=mutate", "-c", "user.email=mutate@example.invalid", "-c", "commit.gpgsign=false",
    "-c", "core.hooksPath=/dev/null", "commit", "-qm", "Copy under mutation");
  // Tests and scripts name tools as node_modules/.bin/<tool> from their root.
  symlinkSync(resolve("node_modules"), join(directory, "node_modules"), "dir");
}

async function runMutation(copy, [, file, from, to, testFile]) {
  const broken = (reason) => ({ state: "BROKEN", reason, failed: [] });
  const path = join(copy, file);
  const directory = mkdtempSync(join(tmpdir(), "htmlgate-mutation-"));
  let original;
  try {
    original = readFileSync(path, "utf8");
    const count = anchors(original, from);
    if (count !== 1) return broken(`anchor found ${count} times in ${file}`);
    const reportFile = join(directory, "result.json");
    const teardownFile = join(directory, "teardown.txt");
    writeFileSync(path, original.replace(from, () => to));
    if (file.startsWith("packages/cli/")) {
      // The mutant has only to type-check: removing code often leaves an import or a local unused.
      const types = await execute("node_modules/.bin/tsc", ["-p", "packages/cli", "--noEmit", "--noUnusedLocals", "false"], copy, process.env);
      if (types.status !== 0) return broken(`the mutated CLI does not type-check: ${(types.stdout + types.stderr).trim().slice(0, 1000)}`);
    }
    const run = await execute("node_modules/.bin/vitest", ["run", testFile, "--reporter", "./scripts/mutation-reporter.mjs"], copy,
      { ...process.env, HTMLGATE_MUTATION_REPORT: reportFile, HTMLGATE_MUTATION_TEARDOWN: teardownFile });
    let report;
    try { report = JSON.parse(readFileSync(reportFile, "utf8")); } catch {}
    const result = classifyMutation(report, run.status, run.signal, testFile, run.stderr);
    let teardown;
    try { teardown = readFileSync(teardownFile, "utf8"); } catch {}
    if (teardown !== "complete") return broken(`global teardown did not complete (${result.reason})`);
    return result;
  } catch (e) {
    return broken(`mutation setup failed: ${e.message}`);
  } finally {
    if (original !== undefined) writeFileSync(path, original);
    rmSync(directory, { recursive: true, force: true });
  }
}

async function gate() {
  const started = Date.now();
  const queue = longestFirst(chosen).map((e) => e.m);
  const workers = Math.min(jobs, queue.length);
  const notCaught = [];
  let completed = 0;
  removeAbandonedCopies();
  mkdirSync(HOME, { recursive: true });
  // Names of this run's own copies, so two gates in one checkout cannot take each other's.
  for (let i = 1; i <= workers; i++) copies.push(join(HOME, `${process.pid}-${i}`));
  for (const copy of copies) makeCopy(copy);
  await Promise.all(copies.map(async (copy) => {
    while (queue.length && !interrupt.signal.aborted) {
      const mutation = queue.shift();
      const [name, , , , testFile] = mutation;
      const begun = Date.now();
      const result = await runMutation(copy, mutation);
      if (interrupt.signal.aborted) break;
      completed++;
      console.log([
        `${result.state.padEnd(7)} ${name} (${testFile}): ${result.reason} [${((Date.now() - begun) / 1000).toFixed(1)} s]`,
        ...result.failed.map((test) => `  ${test.name}: ${test.errors.map((e) => `${e.name}: ${e.message}`).join("; ") || "(no error recorded)"}`),
      ].join("\n"));
      if (result.state !== "CAUGHT") notCaught.push(`${result.state.padEnd(7)} ${name} (${testFile}): ${result.reason}`);
    }
  }));
  if (interrupt.signal.aborted) {
    console.log(`Interrupted after ${completed} of ${chosen.length}: the gate did not complete.`);
    return 130;
  }
  console.log(`\n${((Date.now() - started) / 1000).toFixed(0)} s with ${workers} jobs.`);
  if (notCaught.length === 0) console.log(`All ${chosen.length} planted violations were caught.`);
  else console.log(`${notCaught.length} of ${chosen.length} not caught:\n${notCaught.join("\n")}`);
  return notCaught.length === 0 ? 0 : 1;
}

gate().then((code) => process.exit(code), (e) => {
  console.error(e);
  process.exit(1);
});
