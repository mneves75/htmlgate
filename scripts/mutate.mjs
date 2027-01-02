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
  ["the Author loses private Share access", "src/store.ts", "(d.author = ${reader.email} OR d.read_scope IS NULL)", "(d.author = ${reader.email} AND d.read_scope IS NULL)", "test/share-settings.test.ts"],
  ["settings refuse the signed-in Author", "src/share-settings.ts", ": req.method !== \"GET\") return null;", ": true) return null;", "test/settings-page.test.ts"],
  ["settings reject a same-origin save", "src/share-settings.ts", "if (posted ? !sameOrigin(req, url) :", "if (posted ? true :", "test/settings-page.test.ts"],
  ["a Viewer reads the Author's boards", "src/index.ts", "  if (!isAuthor) return lost();\n", "", "test/boards.test.ts"],
  ["the settings page saves for another site", "src/share-settings.ts", "if (!sameOrigin(req, url)) return fail(", "if (false) return fail(", "test/settings-page.test.ts"],
  ["the settings page saves for a revoked sign-in", "src/share-settings.ts", "if (answer.status === \"stale\") return fail(", "if (false) return fail(", "test/settings-page.test.ts"],
  ["settings are saved over what another session did", "src/store.ts", "every(signedIn(signedInAt), sql`${HELD} = ${revision}`)", "signedIn(signedInAt)", "test/settings-page.test.ts"],
  ["a guest Site ticket loses its audience", "src/serve.ts", "(own ? cfg.aud : `${cfg.aud} guest ${cfg.guestAud}`)", "(own ? cfg.aud : cfg.aud)", "test/sites.test.ts"],
  ["distinct guest audiences are rejected", "src/config.ts", "if (guestAud === aud) return null;", "if (guestAud) return null;", "test/config.test.ts"],
  ["publication retains the previous narrow scope", "src/store.ts", "visibility === \"restricted\" ? visibility : null),", "visibility === \"restricted\" ? visibility : undefined),", "test/share-settings.test.ts"],
  ["shares lose the sandbox header", "src/serve.ts", "const RAW_HEADERS = {\n  \"content-security-policy\": `sandbox ${SHARE_SANDBOX}; frame-ancestors 'self'`,", "const RAW_HEADERS = {\n  \"content-security-policy\": `frame-ancestors 'self'`,", "test/viewer.test.ts"],
  ["the sandbox allows same-origin", "src/pages.ts", '"allow-scripts allow-popups allow-popups-to-escape-sandbox"', '"allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"', "test/viewer.test.ts"],
  ["responses become cacheable", "src/http.ts", '"cache-control": "no-store, ', '"cache-control": "public, max-age=60, ', "test/viewer.test.ts"],
  ["the edge may add its script to our pages and to a gated Share", "src/http.ts", '"no-store, no-transform"', '"no-store"', "test/transport.test.ts"],
  ["the edge may add its script to a Public Share", "src/serve.ts", '"private, no-cache, no-transform"', '"private, no-cache"', "test/viewer.test.ts"],
  ["the edge may add its script to the landing", "site/src/worker.ts", '"public, max-age=300, no-transform"', '"public, max-age=300"', "test/site.test.ts"],
  ["a gated page is left out because its reader says it was kept", "src/serve.ts", "if (!reader && q.req.headers", "if (q.req.headers", "test/viewer.test.ts"],
  ["a gated page may be kept by the browser", "src/serve.ts", "framed(reader ? headers :", "framed(reader && !q.cfg ? headers :", "test/viewer.test.ts"],
  ["a kept Public page is never sent again, whatever Version it was", "src/serve.ts", "?.includes(etag)) {\n    dropEarly(q.ctx, begun);\n    return ok", ") {\n    dropEarly(q.ctx, begun);\n    return ok", "test/viewer.test.ts"],
  ["a kept Public page is sent again every time", "src/serve.ts", "if (!reader && q.req.headers", "if (!q && q.req.headers", "test/viewer.test.ts"],
  ["text is not compressed", "src/http.ts", 'res.headers.set("content-encoding", coding);', ";", "test/transport.test.ts"],
  ["Brotli goes to a client that offered only gzip", "src/http.ts", "accepts.has(name)", 'accepts.has("gzip")', "test/transport.test.ts"],
  ["the edge's own encodings pass for the client's", "src/http.ts", "req.cf?.clientAcceptEncoding ?? ", "", "test/transport.test.ts"],
  ["text goes in an encoding that the client refuses", "src/http.ts", ".filter((one) => !/;\\s*q=0(?:\\.0*)?\\s*$/.test(one))", "", "test/transport.test.ts"],
  ["a client that takes only gzip gets text uncompressed", "src/http.ts", '["br", "gzip"].find', '["br"].find', "test/transport.test.ts"],
  ["pictures are compressed again", "src/http.ts", ' && TEXT.test(res.headers.get("content-type") ?? "")', "", "test/transport.test.ts"],
  ["an answer to HEAD claims an encoding", "src/http.ts", 'res.body && req.method !== "HEAD" && ', "res.body && ", "test/transport.test.ts"],
  ["the landing's text is not compressed", "site/src/worker.ts", "return compressed(req, res);", "return res;", "test/site.test.ts"],
  ["the JWT signature is not checked", "src/access.ts", "const { payload } = await jwtVerify(token, keys(cfg.teamUrl), {", "const payload = JSON.parse(atob(token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))); void ({", "test/viewer.test.ts"],
  ["the audience is not checked", "src/access.ts", "audience,", "", "test/viewer.test.ts"],
  ["the Allowlist is not checked", "src/access.ts", "return signed && cfg.allowlist.has(signed.email) ? signed : null;", "return signed;", "test/viewer.test.ts"],
  ["a request without Fetch Metadata skips the Origin check", "src/http.ts", "return req.headers.get(\"origin\") === url.origin;", "return true;", "test/viewer.test.ts"],
  ["public paths serve Gated Shares", "src/index.ts", "serveShare(q, view[2]!, mode(view[3]), null)", "serveShare(q, view[2]!, mode(view[3]), { email: cfg.author, member: true, own: true })", "test/viewer.test.ts"],
  ["paths match loosely", "src/index.ts", "const VIEW = /^\\/(s|p)\\/([A-Za-z0-9]{12})(\\/raw|\\/pdf)?$/;", "const VIEW = /^\\/+(s|p)\\/([A-Za-z0-9]{12})(\\/raw|\\/pdf)?\\/?/i;", "test/viewer.test.ts"],
  ["a deleted Share's body stays viewable", "src/store.ts", "const LIVE = sql`d.deleted_at IS NULL AND (", "const LIVE = sql`(", "test/viewer.test.ts"],
  ["a Gated Share's body is served on /p/", "src/store.ts", "COALESCE(${n}, d.latest_version) WHERE ${ours(author, slug)} AND ${readableBy(reader)}", "COALESCE(${n}, d.latest_version) WHERE ${ours(author, slug)} AND ${reader ? readableBy(reader) : raw(\"1\")}", "test/viewer.test.ts"],
  ["a Gated Share's viewer page is served on /p/", "src/store.ts", "AND ${readableBy(reader)} ORDER BY v.n DESC", "AND ${reader ? readableBy(reader) : raw(\"1\")} ORDER BY v.n DESC", "test/viewer.test.ts"],
  ["a restricted recipient loses access to the Share", "src/store.ts", "d.read_scope = 'restricted' AND EXISTS", "d.read_scope IS NULL AND d.read_scope = 'restricted' AND EXISTS", "test/share-settings.test.ts"],
  ["saving Private loses retained recipient settings", "src/store.ts", "...(open || emails ? [", "...(visibility || emails ? [", "test/share-settings.test.ts"],
  ["a restricted Share ignores the recipient email", "src/store.ts", "json_each(d.recipient_emails) WHERE value = ${reader.email}", "json_each(d.recipient_emails) WHERE ${reader.email} IS NOT NULL", "test/share-settings.test.ts"],
  ["a revoked Author sign-in can still save settings", "src/store.ts", "every(signedIn(signedInAt), sql`${HELD} = ${revision}`)", "sql`${HELD} = ${revision}`", "test/settings-page.test.ts"],
  ["a Viewer who comes through the guests' door is a guest", "src/index.ts", "member: signed.own || cfg.allowlist.has(signed.email)", "member: signed.own", "test/share-settings.test.ts"],
  ["a token can mint tokens", "src/api.ts", "  route(\"DELETE /api/tokens/:id", "  route(\"POST /api/tokens\", tokenOnly, () => json(201, { token: \"hg_\" })),\n  route(\"DELETE /api/tokens/:id", "test/api.test.ts"],
  ["revoked tokens keep working", "src/store.ts", "const VALID = sql`k.revoked_at IS NULL AND (", "const VALID = sql`(", "test/api.test.ts"],
  ["a new token's page runs a script", "src/pages.ts", "!(note && \"token\" in note) && SCRIPTS.board", "SCRIPTS.board", "test/boards.test.ts"],
  ["the page that asks before an erase runs a script", "src/pages.ts", "!(note && \"confirm\" in note) && SCRIPTS.board", "SCRIPTS.board", "test/boards.test.ts"],
  ["a Viewer's home lists Shares", "src/index.ts", "  if (!visitor.isAuthor) return page(200, readerPage(visitor));\n", "", "test/home.test.ts"],
  ["the home lists another Author's Shares", "src/store.ts", "=> sql`d.author = ${author} AND ${LIVE}`;", "=> sql`${author} IS NOT NULL AND ${LIVE}`;", "test/home.test.ts"],
  ["a Share title on the home is not escaped", "src/html.ts", ": String(p).replace(/[&<>\"']/g, (c) => ESC[c]!);", ": String(p);", "test/home.test.ts"],
  ["a cross-site request passes the Fetch Metadata check", "src/http.ts", "if (site !== null) return site === \"same-origin\";", "if (site !== null) return true;", "test/browser.test.ts"],
  ["raw Shares send a referrer", "src/serve.ts", "const RAW_HEADERS = {\n  \"content-security-policy\": `sandbox ${SHARE_SANDBOX}; frame-ancestors 'self'`,\n  \"referrer-policy\": \"no-referrer\",\n};", "const RAW_HEADERS = {\n  \"content-security-policy\": `sandbox ${SHARE_SANDBOX}; frame-ancestors 'self'`,\n};", "test/viewer.test.ts"],
  ["raw Shares lose Cross-Origin-Resource-Policy", "src/http.ts", '"cross-origin-resource-policy": "same-origin",', "", "test/viewer.test.ts"],
  ["responses lose nosniff", "src/http.ts", '"x-content-type-options": "nosniff",', "", "test/viewer.test.ts"],
  ["plain http is served", "src/index.ts", "  const insecure = cleartext(req, url);\n  if (insecure) return insecure;\n", "", "test/transport.test.ts"],
  ["an API request over plain http is redirected, not refused", "src/index.ts", "if (url.pathname === \"/api\" || url.pathname.startsWith(\"/api/\") || !reads(req)) {", "if (false) {", "test/transport.test.ts"],
  ["a change over plain http is redirected, not refused", "src/index.ts", " || !reads(req)) {", ") {", "test/transport.test.ts"],
  ["bare /api over plain http is redirected, not refused", "src/index.ts", 'if (url.pathname === "/api" || url.pathname.startsWith("/api/")', 'if (url.pathname.startsWith("/api/")', "test/transport.test.ts"],
  ["the https redirect keeps a plain http port", "src/index.ts", '  secure.port = "";\n', "", "test/transport.test.ts"],
  ["a hostname that starts like loopback passes as loopback", "src/index.ts", "LOOPBACK.has(url.hostname)", "[...LOOPBACK].some((h) => url.hostname.startsWith(h))", "test/transport.test.ts"],
  ["responses lose HSTS", "src/http.ts", '"strict-transport-security": "max-age=31536000",', "", "test/transport.test.ts"],
  ["the project config may be a FIFO", "packages/cli/src/config.ts", '    if (!(await fh.stat()).isFile()) throw new CliError("unsafe_path", `${path} is not a regular file.`);\n', "", "test/cli-token.test.ts"],
  ["the project config has no size cap", "packages/cli/src/config.ts", "      if (n > MAX_CONFIG_BYTES) throw new CliError(", "      if (false) throw new CliError(", "test/cli-config.test.ts"],
  ["the project config is parsed with a backtracking pattern", "packages/cli/src/config.ts", String.raw`  for (const line of text.split(/\r?\n/)) {
    const m = API_URL.exec(line);
    if (m) return m[1] || m[2] || null;
  }
  return null;`, String.raw`  const m = /^\s*api_url\s*=\s*(?:"([^"]*)"|'([^']*)')\s*(?:#.*)?$/m.exec(text);
  return m?.[1] || m?.[2] || null;`, "test/patterns.test.ts"],
  ["the Access cookie goes with cross-site requests", "scripts/setup.mjs", 'same_site_cookie_attribute: "lax",', "", "test/operator.test.ts"],
  ["the Access cookie is readable by scripts", "scripts/setup.mjs", "http_only_cookie_attribute: true,", "http_only_cookie_attribute: false,", "test/operator.test.ts"],
  ["guest Access accepts a different IdP list", "scripts/setup.mjs", " || !sameStrings(app.allowed_idps, expected.allowed_idps)", "", "test/operator.test.ts"],
  ["smoke sends its requests back to back", "scripts/smoke.mjs", "  if (wait > 0) await new Promise((r) => setTimeout(r, wait));\n", "", "test/smoke.test.ts"],
  ["smoke accepts an Instance that answers plain http", "scripts/smoke.mjs", 'must(upgraded || (p === "/api/shares" && r.status === 403)', "must(true", "test/smoke.test.ts"],
  ["the not-found page is not sandboxed", "src/pages.ts", "{ style: INLINE.lost, sandbox: true });", "{ style: INLINE.lost });", "test/viewer.test.ts"],
  ["a token of another Author is accepted", "src/api.ts", 'if (row.author !== cfg.author) return fail(401, "unauthorized", "This token belongs to no Author on this Instance.");', "", "test/api-versions-owner.test.ts"],
  ["pruned bodies stay in R2", "src/store.ts", "    await this.bodies.delete(due.map((t) => t.body_key));\n", "", "test/storage.test.ts"],
  ["publishing can carry the gate field", "src/api.ts", 'if (key === "public") throw new HttpError(400, "invalid_arg", "Publishing never changes the gate. Use POST /api/shares/:slug/visibility.");', 'if (key === "public") continue;', "test/api.test.ts"],
  ["the size cap counts characters", "src/api.ts", "const size = encoded.byteLength;", "const size = body.html.length;", "test/api.test.ts"],
  ["the Version window is not enforced", "src/store.ts", "WHERE slug = ${slug}) - ${KEEP_VERSIONS} AND", "WHERE slug = ${slug}) - 1000 AND", "test/api.test.ts"],
  ["missing settings fail open", "src/config.ts", "if (!teamUrl || !TEAM_URL.test(teamUrl) || !URL.canParse(teamUrl) || !aud || !author || !EMAIL.test(author)) return null;", "", "test/config.test.ts"],
  ["the team URL may be plain http anywhere", "src/config.ts", "const TEAM_URL = /^(https:\\/\\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+|http:\\/\\/(127\\.0\\.0\\.1|localhost)(:[0-9]{1,5})?)$/i;", "const TEAM_URL = /^https?:\\/\\/[^/]+$/;", "test/config.test.ts"],
  ["API paths under a Share match loosely", "src/api.ts", 'VALUES[name] ?? "([^/]*)")}$`)', 'VALUES[name] ?? "([^/]*)")}/?$`)', "test/api.test.ts"],
  ["a request body is read to its end before the cap", "src/http.ts", "    if (size > max) return null;\n", "", "test/limits.test.ts"],
  ["the token form has no size cap", "src/index.ts", "const form = await readCapped(req, MAX_FORM_BYTES);", "const form = await readCapped(req, 1e12);", "test/viewer.test.ts"],
  ["a refused publish uploads anyway", "src/store.ts", "    if (!row) return false;\n", "", "test/past-bugs.test.ts"],
  ["a written Version leaves its upload in the ledger", "src/store.ts", "[sql`DELETE FROM trash WHERE body_key = ${key} AND ${wrote}`]", "[]", "test/limits.test.ts"],
  ["an expired reservation can be claimed", "src/store.ts", "WHERE body_key = ${key} AND due_at > ${CLOCK})`;", "WHERE body_key = ${key})`;", "test/model-publish.test.ts"],
  ["no storage cap", "src/store.ts", "+ ${cost} <= ${limit}`;", "+ ${cost} <= ${limit} + 1e15`;", "test/limits.test.ts"],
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
  ["setup writes before it checks the domain", "scripts/setup.mjs", "    checkDomain(inst, cf);\n", "", "test/setup-ownership.test.ts"],
  ["setup replaces a foreign address record", "scripts/setup.mjs", "ADDRESS_TYPES.has(r.type) && ", "false && ", "test/operator.test.ts"],
  ["the first deploy answers at the custom domain", "scripts/setup.mjs", "...(open && inst.domain ?", "...(inst.domain ?", "test/operator.test.ts"],
  ["an Instance with a Custom Domain stays on workers.dev", "scripts/setup.mjs", "workers_dev: open && !inst.domain,", "workers_dev: open,", "test/operator.test.ts"],
  ["setup accepts a deploy that left workers.dev on beside the domain", "scripts/setup.mjs", "if (dev) throw", "if (false) throw", "test/operator.test.ts"],
  ["an Instance records every request", "scripts/setup.mjs", "invocation_logs: false", "invocation_logs: true", "test/operator.test.ts"],
  ["an Instance records traces", "scripts/setup.mjs", "traces: { enabled: false }", "traces: { enabled: true }", "test/operator.test.ts"],
  ["no rate limit", "src/api.ts", "else if (!(await limit.limit({ key: c.token.id })).success)", "else if (false)", "test/limits.test.ts"],
  ["the CLI follows redirects with its token", "packages/cli/src/api.ts", 'redirect: "manual",', 'redirect: "follow",', "test/cli-answers.test.ts"],
  ["the CLI sends plain http beyond loopback", "packages/cli/src/config.ts", 'if (u.protocol !== "https:" && !(u.protocol === "http:" && LOOPBACK.has(u.hostname))) {', "if (false) {", "test/cli-config.test.ts"],
  ["the CLI reads an answer of any size", "packages/cli/src/api.ts", "if (size > MAX_RESPONSE_BYTES) break;", "", "test/cli-answers.test.ts"],
  ["a title's newline forges a row", "packages/cli/src/bin.ts", 'const cell = (s: string) => s.replace(/[\\t\\n]/g, " ");', "const cell = (s: string) => s;", "test/past-bugs.test.ts"],
  ["a server's error message forges a hint line", "packages/cli/src/bin.ts", "`error: ${cell(e.message)}", "`error: ${e.message}", "test/cli-answers.test.ts"],
  ["the CLI does not say that nobody ran the scripts", "packages/cli/src/bin.ts", "...(scripted ? {", "...(!scripted ? {", "test/cli.test.ts"],
  ["a script from elsewhere is not seen", "packages/cli/src/files.ts", "if (tag && !DATA.test(tag))", "if (script && !DATA.test(tag))", "test/cli-site.test.ts"],
  ["data in a page passes for a script", "packages/cli/src/files.ts", "if (tag && !DATA.test(tag))", "if (tag)", "test/cli-site.test.ts"],
  ["a script in a tag is not seen", "packages/cli/src/files.ts", "if (/^on[a-z]/i.test(name!))", "if (false)", "test/cli-site.test.ts"],
  ["an example of a tag passes for one", "packages/cli/src/files.ts", "const TAG = /<[a-z](?:", "const TAG = /(?:", "test/cli-site.test.ts"],
  ["a tag ends at a \">\" that it quotes", "packages/cli/src/files.ts", "const TAG = /<[a-z](?:[^<>\"']+|\"[^\"]*\"|'[^']*')*/gi;", "const TAG = /<[a-z][^<>]*/gi;", "test/cli-site.test.ts"],
  ["the address that the CLI suggests does not start at the page's base", "packages/cli/src/files.ts", "posix.relative(folder, wanted)", "posix.relative(posix.dirname(page), wanted)", "test/cli-site.test.ts"],
  ["publish follows a link on the way to the file (macOS)", "packages/cli/src/files.ts", "open(real, flags | O_NOFOLLOW_ANY)", "open(real, flags)", "test/cli-site.test.ts", "darwin"],
  ["publish follows a link on the way to the file (Linux)", "packages/cli/src/files.ts", "if (resolved !== path) {", "if (false) {", "test/cli-site.test.ts", "linux"],
  ["a token name may carry control characters", "src/index.ts", "if (!name || name.length > 64 || /(?![\\u200c\\u200d])[\\p{Cc}\\p{Cf}]/u.test(name)) return \"bad-name\";", "if (!name || name.length > 64) return \"bad-name\";", "test/viewer.test.ts"],
  ["the token command prints control characters", "scripts/token.mjs", 'const name = t.name.replace(/(?![\\u200c\\u200d])[\\p{Cc}\\p{Cf}]/gu, "");', "const name = t.name;", "test/workerd.test.ts"],
  ["the CLI prints tokens", "packages/cli/src/bin.ts", 'const redact = (s: string) => s.replace(/hg_[A-Za-z0-9]{40}/g, "hg_…");', "const redact = (s: string) => s;", "test/cli-token.test.ts"],
  ["an environment token goes to the Instance a project file names", "packages/cli/src/config.ts", "if (!env.HTMLGATE_URL?.trim()) {", "if (false) {", "test/cli-config.test.ts"],
  ["a stored token goes to any Instance", "packages/cli/src/config.ts", "const token = (await readStore(p.store))[chosen.api_url];", "const token = Object.values(await readStore(p.store))[0];", "test/cli-config.test.ts"],
  ["login takes its URL from the project config", "packages/cli/src/bin.ts", "const raw = args[0] ?? envUrl;", "const raw = args[0] ?? envUrl ?? (await selectInstance(p, process.env)).api_url;", "test/cli-token.test.ts"],
  ["login saves a token it never checked", "packages/cli/src/bin.ts", "  await new InstanceApi(origin, token).listShares({ pageSize: 1 });\n  await save(p, origin, token);", "  await save(p, origin, token);", "test/cli-token.test.ts"],
  ["the credential store is readable by others", "packages/cli/src/config.ts", 'const fh = await open(tmp, "wx", 0o600);', 'const fh = await open(tmp, "wx", 0o644);', "test/cli-token.test.ts"],
  ["login writes through a symlink", "packages/cli/src/config.ts", "if (st.isSymbolicLink()) throw", "if (false) throw", "test/cli-config.test.ts"],
  ["a matched upsert drops the Share's other tags", "packages/cli/src/bin.ts", "matched ? fields : { ...fields, ...(hasMeta ? { metadata } : {}) }", "{ ...fields, ...(hasMeta ? { metadata } : {}) }", "test/cli.test.ts"],
  ["the CLI waits forever on a stalled answer", "packages/cli/src/api.ts", "        signal: AbortSignal.timeout(TIMEOUT_MS),\n", "", "test/cli-answers.test.ts"],
  ["a relative XDG_CONFIG_HOME puts credentials in the project", "packages/cli/src/config.ts", "env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME) ?", "env.XDG_CONFIG_HOME ?", "test/cli-config.test.ts"],
  ["a loose credentials directory stays loose", "packages/cli/src/config.ts", "  await chmod(dir, 0o700);", "  void chmod;", "test/cli-token.test.ts"],
  ["login sends the environment's token to any Instance", "packages/cli/src/bin.ts", "envToken && envUrl && instanceOrigin(envUrl) === origin)", "envToken)", "test/cli-token.test.ts"],
  ["a stored origin is trusted as written", "packages/cli/src/config.ts", 'if (typeof token !== "string" || !isOrigin(origin)) throw damaged();', 'if (typeof token !== "string") throw damaged();', "test/cli-config.test.ts"],
  ["text output passes terminal escapes through", "packages/cli/src/bin.ts", 'const printable = (s: string) => s.replace(/[\\u0000-\\u0008\\u000b-\\u001f\\u007f-\\u009f\\u061c\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069]/g, "");', "const printable = (s: string) => s;", "test/past-bugs.test.ts"],
  ["upsert updates the first of several matches", "packages/cli/src/bin.ts", "if (found.total > 1) {", "if (false) {", "test/cli.test.ts"],
  ["the landing loses its CSP", "site/src/worker.ts", `  "content-security-policy": "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; img-src 'self'; media-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",\n`, "", "test/site.test.ts"],
  ["the landing preview is indexable", "site/src/worker.ts", 'if (url.hostname !== site.hostname) res.headers.set("x-robots-tag", "noindex");', 'if (false) res.headers.set("x-robots-tag", "noindex");', "test/site.test.ts"],
  ["the landing loses HSTS", "site/src/worker.ts", '"strict-transport-security": "max-age=31536000; includeSubDomains",', "", "test/site.test.ts"],
  ["a visitor off the Allowlist gets a not-found unlike a Viewer's", "src/index.ts", "  if (!signedIn) return lost();", "  if (!signedIn) return html(404, notFoundPage(cfg.language, { home: \"author\" }));", "test/viewer.test.ts"],
  ["pages allow any inline style", "src/pages.ts", "`'sha256-${style.sha256}'`", "\"'unsafe-inline'\"", "test/language.test.ts"],
  ["an unknown page language is accepted", "src/config.ts", '  if (language !== "en" && language !== "pt-BR") return null;\n', "", "test/language.test.ts"],
  ["anyone signed in can erase a Share", "src/index.ts", "  if (!isAuthor) return lost();\n", "", "test/erase.test.ts"],
  ["erasing answers a GET", "src/index.ts", "if (path === \"/erase\" && req.method === \"POST\") return", "if (path === \"/erase\") return", "test/erase.test.ts"],
  ["erasing skips the Origin check", "src/index.ts", "const own = sameOrigin(req, url);", "const own = true;", "test/erase.test.ts"],
  ["the erase form takes any size", "src/index.ts", "  if (form === null) return refuse(413, \"too-large\");\n  if (!slug)", "  if (!slug)", "test/erase.test.ts"],
  ["after an erase the home opens at its foot", "src/index.ts", "?erased=${slug}#top`", "?erased=${slug}`", "test/erase.test.ts"],
  ["erasing leaves the bodies to the hourly cleanup", "src/index.ts", "  ctx.waitUntil(store.eraseBodies(slug).catch((e) => console.error(\"erase cleanup\", e, \"The hourly cleanup deletes these bodies instead.\")));\n", "", "test/erase.test.ts"],
  ["an erased Share keeps its Versions", "src/store.ts", "      ...release(sql`v.slug IN (${own})`),\n", "", "test/erase.test.ts"],
  ["erasing reaches another Author's Share", "src/store.ts", "AND d.author = ${author} AND ${signedIn(signedInAt)}`;", "AND ${author} IS NOT NULL AND ${signedIn(signedInAt)}`;", "test/erase.test.ts"],
  ["a pre-revocation sign-in can erase a Share", "src/store.ts", "AND d.author = ${author} AND ${signedIn(signedInAt)}`;", "AND d.author = ${author}`;", "test/erase.test.ts"],
  ["every visitor sees the Erase control", "src/serve.ts", "erase: settings && reader.own,", "erase: true,", "test/erase.test.ts"],
  ["the home's form erases without asking", "src/index.ts", "  if (fields.get(\"confirm\") !== \"1\") return say(200, { confirm: { slug, title } });\n", "", "test/erase.test.ts"],
  ["erasing keeps the legacy bodies", "src/store.ts", "...(old ? [\"versions_d1_legacy\"] : [])", "...[]", "test/erase.test.ts"],
  ["erasing skips the R2 prefix sweep", "src/store.ts", "      if (keys.length) await this.bodies.delete(keys);\n", "", "test/erase.test.ts"],
  ["erasing sweeps every Share's bodies", "src/store.ts", "{ prefix: `bodies/${slug}/` }", "{ prefix: \"bodies/\" }", "test/erase.test.ts"],
  ["the erase lookup ignores the Author", "src/store.ts", "SELECT title FROM shares WHERE slug = ${slug} AND author = ${author}`", "SELECT title FROM shares WHERE slug = ${slug} AND ${author} IS NOT NULL`", "test/erase.test.ts"],
  ["an erase question does not escape the title", "src/pages.ts", "html`Erase <strong>${title}</strong> for good?", "html`Erase <strong>${new Safe(title)}</strong> for good?", "test/erase.test.ts"],
  ["the erased note shows any text from the link", "src/index.ts", "SLUG.test(slug) ? store.eraseTarget(cfg.author, slug, 0) : undefined", "store.eraseTarget(cfg.author, slug, 0)", "test/erase.test.ts"],
  ["a link makes the home say a live Share was erased", "src/index.ts", "erased?.title === null ?", "erased ?", "test/erase.test.ts"],
  ["any www host redirects to the landing", "site/src/worker.ts", "if (url.hostname === `www.${site.hostname}`) {", 'if (url.hostname.startsWith("www.")) {', "test/site.test.ts"],
  ["omitted metadata overwrites a concurrent change", "src/store.ts", "assign({ title, description, tags });", "assign({ title, description, tags: tags ?? \"{}\" });", "test/store-races.test.ts"],
  ["omitted description overwrites a concurrent change", "src/store.ts", "assign({ title, description, tags });", "assign({ title, description: description === undefined ? \"lost\" : description, tags });", "test/store-races.test.ts"],
  ["the CLI loses literal metadata keys", "packages/cli/src/files.ts", "const out: Record<string, string> = Object.create(null);", "const out: Record<string, string> = {};", "test/cli-answers.test.ts"],
  ["smoke follows an authenticated redirect", "scripts/lib.ts", "redirect: \"manual\", ", "", "test/smoke.test.ts"],
  ["smoke trusts an unsafe cleanup slug", "scripts/smoke.mjs", "  must(typeof slug === \"string\" && /^[A-Za-z0-9]{12}$/.test(slug), \"publish: invalid slug in the created Share response\");\n", "", "test/smoke.test.ts"],
  ["a mutation timeout is mistaken for an assertion", "scripts/mutation-reporter.mjs", '  if (failed.some((t) => !t.errors.length || t.errors.some((e) => e.name !== "AssertionError"))) return broken("test timeout or runtime failure, not an assertion", failed);\n', "", "test/mutation-gate.test.ts"],
  ["a mutation accepts an incomplete global teardown", "scripts/mutate.mjs", 'if (teardown \x21== "complete")', "if (false)", "test/mutation-gate.test.ts"],
  ["a mutation accepts a late runner close error", "scripts/mutation-reporter.mjs", '  if (stderr.trim()) return broken(`runner stderr must be diagnosed: ${stderr.trim().slice(0, 1000)}`);\n', "", "test/mutation-gate.test.ts"],
  ["site files lose the sandbox header", "src/serve.ts", "const SITE_HEADERS = {\n  \"content-security-policy\": `sandbox ${SHARE_SANDBOX}; frame-ancestors 'self'`,", "const SITE_HEADERS = {\n  \"content-security-policy\": `frame-ancestors 'self'`,", "test/sites.test.ts"],
  ["site files send a referrer", "src/serve.ts", "  \"access-control-allow-origin\": \"*\",\n  \"referrer-policy\": \"no-referrer\",\n", "  \"access-control-allow-origin\": \"*\",\n", "test/sites.test.ts"],
  ["errors under /f/ send a referrer", "src/index.ts", "    if (/^\\/[fc]\\//.test(url.pathname)) res.headers.set(\"referrer-policy\", \"no-referrer\");\n", "", "test/sites.test.ts"],
  ["a Gated site's files are served on /p/", "src/store.ts", "b.sha256 = vb.sha256\n      WHERE ${ours(author, slug)} AND ${readableBy(reader)}", "b.sha256 = vb.sha256\n      WHERE ${ours(author, slug)} AND ${reader ? readableBy(reader) : raw(\"1\")}", "test/sites.test.ts"],
  ["an expired ticket still opens files", "src/serve.ts", "  if (t.exp > now) return", "  return", "test/sites.test.ts"],
  ["a ticket outlives its person's place on the Allowlist", "src/serve.ts", "own && !member ? null : { t, reader: { email, member } }", "{ t, reader: { email, member: true } }", "test/sites.test.ts"],
  ["a ticket opens another Version", "src/serve.ts", "serveSiteFile(q, t.slug, t.n, rest, reader)", "serveSiteFile(q, t.slug, 1, rest, reader)", "test/sites.test.ts"],
  ["pdf export drops the sandbox header", "src/serve.ts", "const PRINT_HEADERS = {\n  \"content-security-policy\": `sandbox ${SHARE_SANDBOX} allow-modals; frame-ancestors 'none'`,", "const PRINT_HEADERS = {\n  \"content-security-policy\": \"frame-ancestors 'none'\",", "test/pdf-export.test.ts"],
  ["pdf export allows framing", "src/serve.ts", "const PRINT_HEADERS = {\n  \"content-security-policy\": `sandbox ${SHARE_SANDBOX} allow-modals; frame-ancestors 'none'`,", "const PRINT_HEADERS = {\n  \"content-security-policy\": `sandbox ${SHARE_SANDBOX} allow-modals; frame-ancestors *`,", "test/pdf-export.test.ts"],
  ["pdf export sends a referrer", "src/serve.ts", "const PRINT_HEADERS = {\n  \"content-security-policy\": `sandbox ${SHARE_SANDBOX} allow-modals; frame-ancestors 'none'`,\n  \"referrer-policy\": \"no-referrer\",\n};", "const PRINT_HEADERS = {\n  \"content-security-policy\": `sandbox ${SHARE_SANDBOX} allow-modals; frame-ancestors 'none'`,\n};", "test/pdf-export.test.ts"],
  ["pdf export skips print helper injection", "src/serve.ts", "ok(withPrintHelper(doc, base), HTML", "ok(doc, HTML", "test/pdf-export.test.ts"],
  ["site pdf export drops base href", "src/serve.ts", "withPrintHelper(doc, base)", "withPrintHelper(doc)", "test/pdf-export.test.ts"],
  ["erase drops persistent erase_sweeps ledger", "src/store.ts", "      sql`INSERT INTO erase_sweeps (slug, due_at) SELECT slug, ${CLOCK} FROM (${own}) WHERE 1 ON CONFLICT (slug) DO UPDATE SET due_at = excluded.due_at`,\n", "", "test/erase.test.ts"],
  ["a ticket is not bound to its Instance", "src/ticket.ts", "`htmlgate ticket 1 ${aud}`", "`htmlgate ticket 1`", "test/sites.test.ts"],
  ["an encoded slash passes in a site's path", "src/zip.ts", "    if (decoded.some((part) => part.includes(\"/\"))) return null;\n", "", "test/past-bugs.test.ts"],
  ["a zip may climb out with ..", "src/zip.ts", "part === \"\" || part === \".\" || part === \"..\"", "part === \"\" || part === \".\"", "test/zip.test.ts"],
  ["a zip may hold a symbolic link", "src/zip.ts", "const type = u16(at + 40) & 0o170000;", "const type = 0 as number;", "test/zip.test.ts"],
  ["a zip's entries may overlap", "src/zip.ts", "if (e.start < at) throw", "if (false) throw", "test/zip.test.ts"],
  ["a zip file's size is taken on trust", "src/zip.ts", "if (size !== e.size) throw", "if (false) throw", "test/zip.test.ts"],
  ["a zip file's checksum is ignored", "src/zip.ts", "if (sum !== e.crc) throw", "if (false) throw", "test/zip.test.ts"],
  ["a site file serves past its size", "src/zip.ts", "if (left < 0) throw", "if (false) throw", "test/zip.test.ts"],
  ["an Instance without a ticket key runs", "src/config.ts", "  if (!isTicketKey(ticketKey)) return null;\n", "", "test/config.test.ts"],
  ["the CLI publishes a folder's dotfiles", "packages/cli/src/files.ts", "entry.name.startsWith(\".\") || (dir === root", "(entry.name.startsWith(\".\") && entry.name !== \".fixture-note\") || (dir === root", "test/cli-site.test.ts"],
  ["the CLI says nothing about an address outside the Share", "packages/cli/src/files.ts", "if (!inside) out.push(", "if (false) out.push(", "test/cli-site.test.ts"],
  ["an upload tells a limited token that the Author has the file", "src/store.ts", "if (kept) return first?.length ? \"created\" : \"exists\";", "if (kept) return \"exists\";", "test/cas-blobs.test.ts"],
  ["an address that climbs out of the Share is taken for one inside", "packages/cli/src/files.ts", "const TOP = \"/~/\";", "const TOP = \"/\";", "test/cli-site.test.ts"],
  ["a page that is not UTF-8 is published with letters lost", "packages/cli/src/files.ts", "fatal: true, ignoreBOM: true", "fatal: false, ignoreBOM: true", "test/cli-site.test.ts"],
  ["clone --version prints the CLI's version", "packages/cli/src/bin.ts", " && !(isCommand(name) && \"version\" in OPTIONS[name])", "", "test/cli.test.ts"],
  ["an expired token is listed as live", "packages/cli/src/bin.ts", "t.expires_at && t.expires_at <= Date.now() ? \"expired\" : \"live\"", "\"live\"", "test/cli.test.ts"],
  ["the CLI says nothing about a file the Share lacks", "packages/cli/src/files.ts", "else if (!there.has(wanted)) out.push(", "else if (false) out.push(", "test/cli-site.test.ts"],
  ["the CLI says nothing about storage a Share does not have", "packages/cli/src/files.ts", "if (storage) out.push(", "if (false) out.push(", "test/cli-site.test.ts"],
  ["a date in --expires ends as that day starts", "packages/cli/src/files.ts", ".add({ days: 1 })", "", "test/cli-site.test.ts"],
  ["the CLI uploads what the Instance could not have asked for", "packages/cli/src/api.ts", "isNonNegInt(i) && i < distinct.length", "isNonNegInt(i) || true", "test/cli-site.test.ts"],
  ["tokens attenuate reads a token from its arguments", "packages/cli/src/bin.ts", "if (from !== undefined && from !== \"-\") {", "if (false) {", "test/capability-tokens.test.ts"],
  ["an expired Share's body stays viewable", "src/store.ts", "d.deleted_at IS NULL AND (d.expires_at IS NULL OR d.expires_at > ${CLOCK})`;", "d.deleted_at IS NULL`;", "test/expiry.test.ts"],
  ["an expiry date out of range is accepted", "src/api.ts", "at < now + MIN_EXPIRY_MS || at > now + maxMs", "false", "test/expiry.test.ts"],
  ["a publish re-checks liveness after its INSERT", "src/store.ts", "WHERE slug = ${slug} AND ${wrote} RETURNING ${SHARE}", "WHERE slug = ${slug} AND expires_at > ${CLOCK} AND ${wrote} RETURNING ${SHARE}", "test/expiry.test.ts"],
  ["expiry cleanup deletes Versions without queuing their bodies", "src/store.ts", "  toTrash(sql`SELECT v.body_key, MAX(v.size, ${FLOOR}), ${CLOCK}, ${NONCE} FROM versions v WHERE ${gone}`),\n", "", "test/expiry.test.ts"],
  ["an expired Share's fields still change", "src/store.ts", "sql`WHERE ${ours(author, slug)} AND ${allowed}`, all", "sql`WHERE d.slug = ${slug} AND d.author = ${author} AND ${allowed}`, all", "test/expiry.test.ts"],
  ["an expired ticket's navigation is not sent back through the gate", "src/serve.ts", "  return redirect(`${url.hostname === cfg.contentDomain", "  return null; redirect(`${url.hostname === cfg.contentDomain", "test/sites.test.ts"],
  ["a zip may hide data after its directory", "src/zip.ts", "  if (start + size < at) throw stray();\n", "", "test/past-bugs.test.ts"],
  ["an encrypted zip entry is accepted", "src/zip.ts", "if (flags & 0x41) throw", "if (false) throw", "test/zip.test.ts"],
  ["a zip's local header may disagree with its directory", "src/zip.ts", "if (!same) throw", "if (false) throw", "test/zip.test.ts"],
  ["a zip may hold one path twice", "src/zip.ts", "if (seen.has(path)) throw", "if (false) throw", "test/zip.test.ts"],
  ["a site may hold more than 1,000 files", "src/zip.ts", "if (paths.length > SITE_LIMITS.files) throw", "if (false) throw", "test/zip.test.ts"],
  ["a site's file may pass 5 MiB", "src/zip.ts", "if (size > SITE_LIMITS.fileBytes) throw", "if (false) throw", "test/zip.test.ts"],
  ["a site may pass 25 MiB unzipped", "src/zip.ts", "  if (total > SITE_LIMITS.totalBytes) throw tooLarge(", "  if (false) throw tooLarge(", "test/zip.test.ts"],
  ["a zip path may hold a backslash", "src/zip.ts", "  if (path.includes(\"\\\\\")) throw invalid(", "  if (false) throw invalid(", "test/zip.test.ts"],
  ["a site's zip download loses its CSP", "src/api.ts", "const headers = { \"content-security-policy\": SEALED, \"content-disposition\"", "const headers = { \"content-disposition\"", "test/sites.test.ts"],
  ["an Instance without its write limit takes changes", "src/api.ts", "if (!limit) res = fail(", "if (!limit) return answer(); if (!limit) res = fail(", "test/limits.test.ts"],
  ["a request of fields alone may be as large as a page", "src/api.ts", "fieldsOnly ? MAX_FIELDS_BYTES : MAX_REQUEST_BYTES", "MAX_REQUEST_BYTES", "test/limits.test.ts"],
  ["a failed purge stops the trash from being emptied", "src/index.ts", "        failures.push(e);\n", "        throw e;\n", "test/expiry.test.ts"],
  ["a sign-in failure logs the token", "src/access.ts", "\"Nobody can sign in until the team's keys can be read.\");", "token);", "test/viewer.test.ts"],
  ["setup deploys uncommitted source", "scripts/setup.mjs", "  if (dirty) throw new Error(", "  if (false) throw new Error(", "test/setup-ownership.test.ts"],
  ["the visibility switch takes unknown fields", "src/api.ts", "Object.keys(body).length !== 1", "false", "test/api.test.ts"],
  ["the landing's analytics keeps a session id", "site/public/glass-boot.js", "    ev.session_id = null;\n", "", "test/site.test.ts"],
  ["the landing's analytics gets the page's whole address in its Referer", "site/public/glass-boot.js", 'next.referrerPolicy = "no-referrer";', "", "test/site.test.ts"],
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
  ["smoke accepts a cleartext Access redirect","scripts/smoke.mjs","to?.protocol === \"https:\"","true","test/smoke.test.ts"],
  ["smoke accepts Access text outside the team hostname","scripts/smoke.mjs","/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.cloudflareaccess\\.com$/.test(to.hostname)","true","test/smoke.test.ts"],
  ["smoke accepts credentials or a port in an Access redirect","scripts/smoke.mjs","&& !to.username && !to.password && !to.port","","test/smoke.test.ts"],
  ["smoke leaves fetch and body reads unbounded", "scripts/lib.ts", ", signal: init.signal ?? AbortSignal.timeout(ms) }", " }", "test/smoke.test.ts"],
  ["the mutation reporter certifies mixed skipped controls","scripts/mutation-reporter.mjs",'!ended(t, "pending")', '!ended(t, "pending", "skipped")',"test/mutation-gate.test.ts"],
  ["the reporter forgets a hook that failed before the assertion", "scripts/mutation-reporter.mjs", "stopped ? this.suites.get(s.id) : s.errors()", "stopped ? [] : s.errors()", "test/mutation-gate.test.ts"],
  ["a test that skips itself passes for one that the stop left", "scripts/mutation-reporter.mjs", " && \x21this.skipped.has(t.id)", "", "test/mutation-gate.test.ts"],
  ["of two --only, the first is dropped without a word", "scripts/mutate.mjs", "if (twice) \x74hrow", "if (false) throw", "test/mutation-gate.test.ts"],
  ["what a stopped run made stays in the temporary folder", "scripts/mutate.mjs", "\x54MPDIR: directory, ", "", "test/mutation-gate.test.ts"],
  ["a run by hand certifies tests that fail already", "scripts/mutate.mjs", "if (control.status \x21== 0 && !interrupt.signal.aborted) throw", "if (false) throw", "test/mutation-gate.test.ts"],
  ["setup creates a database before R2 safety discovery","scripts/setup.mjs","  step(\"finding or creating the R2 bucket\");","  if (freshDb) sh(WRANGLER, [\"d1\", \"create\", dbName]);\n  step(\"finding or creating the R2 bucket\");","test/setup-ownership.test.ts"],
  ["setup ignores malformed competing Access destinations","scripts/setup.mjs","if (!validDestinations) throw new Error(\"Malformed Access destinations; cannot establish Instance ownership.\");","if (false) throw new Error(\"Malformed Access destinations; cannot establish Instance ownership.\");","test/setup-ownership.test.ts"],
  ["setup reads only the first R2 bucket page","scripts/setup.mjs","if (!buckets.length) return all;","return all.concat(buckets);","test/setup-ownership.test.ts"],
  ["setup accepts non-advancing or duplicate R2 bucket names","scripts/setup.mjs","if (bucket.name <= after) throw new Error(\"R2 bucket names are ambiguous or not advancing.\");","if (false) throw new Error(\"R2 bucket names are ambiguous or not advancing.\");","test/setup-ownership.test.ts"],
  ["smoke opens what a page frames as a page of its own", "scripts/smoke.mjs", "await visit(address, \"iframe\")", "await visit(address)", "test/smoke.test.ts"],
  ["smoke accepts a body that its viewer may not frame", "scripts/smoke.mjs", "policy === SANDBOX && new URL(address, base).origin === base", "policy === SANDBOX", "test/smoke.test.ts"],
  ["smoke never opens the page of a site", "scripts/smoke.mjs", "    await framed(home, index);\n", "", "test/smoke.test.ts"],
  ["smoke accepts a frame that answers with an error", "scripts/smoke.mjs", "  must(res.statusCode === 200, `${path} answered a browser ${res.statusCode}`);\n", "", "test/smoke.test.ts"],
  ["the inventory takes a publish under way for a fault", "scripts/storage-inventory.mjs", "!before.has(key) && !after.has(key)", "!before.has(key)", "test/storage-inventory.test.ts"],
  ["the inventory takes a deletion under way for a missing body", "scripts/storage-inventory.mjs", "before.get(key) && after.get(key)", "before.get(key) && after.has(key)", "test/storage-inventory.test.ts"],
  ["the inventory takes an upload under way for a missing body", "scripts/storage-inventory.mjs", "before.get(key) && after.get(key)", "after.get(key)", "test/storage-inventory.test.ts"],
  ["the inventory takes a body that came and went for an orphan", "scripts/storage-inventory.mjs", "unnamed.filter(({ key }) => still.has(key))", "unnamed", "test/storage-inventory.test.ts"],
  ["the inventory takes the first page for the bucket", "scripts/storage-inventory.mjs", "if (!page.length) return objects;", "if (!page.length || objects.length) return objects;", "test/storage-inventory.test.ts"],
  ["the inventory does not hear that a list goes on", "scripts/storage-inventory.mjs", "more: stderr.includes('\"is_truncated\":true')", "more: false", "test/storage-inventory.test.ts"],
  ["the inventory counts an object twice", "scripts/storage-inventory.mjs", "      if (seen.has(key)) throw new Error(\"R2 inventory returned an object twice.\");\n", "", "test/storage-inventory.test.ts"],
  ["a large Instance's database answer does not fit", "scripts/setup.mjs", ", maxBuffer: 2 ** 28, ...opts }", ", ...opts }", "test/storage-inventory.test.ts"],
  ["a limited token has all power in a release that does not know limits", "scripts/token.mjs", "(limited ? \"scoped:\" : \"\") + ", "", "test/operator.test.ts"],
  ["revoke-all ignores the option that would have narrowed it", "scripts/token.mjs", "if (limit && cmd !== \"create\")", "if (false)", "test/operator.test.ts"],
  ["the operator's token takes a limit in another notation", "scripts/token.mjs", "POSITIVE.test(days) && ", "", "test/operator.test.ts"],
  ["the operator's token takes a Share its role does not use", "scripts/token.mjs", " : slug !== undefined) throw new Error(\"--role", " : false) throw new Error(\"--role", "test/operator.test.ts"],
  ["a release may be of a day that does not exist", "scripts/sync-version.mjs", " || !isDay(date)", "", "test/lint.test.ts"],
  ["the day of a release may be spelled in another way", "scripts/sync-version.mjs", "/^\\d{4}-\\d{2}-\\d{2}$/.test(text) && ", "", "test/lint.test.ts"],
  ["a release without a day is of the day in UTC", "scripts/sync-version.mjs", "Temporal.Now.plainDateISO().toString()", "new Date().toISOString().slice(0, 10)", "test/lint.test.ts"],
  ["the changelog may carry another day than the release", "scripts/sync-version.mjs", "  [\"CHANGELOG.md\", new RegExp(`^(## \\\\[${version.replaceAll(\".\", \"\\\\.\")}\\\\] - )\\\\S+()$`, \"gm\"), date],\n", "", "test/lint.test.ts"],
  ["a document may show a flag that is only a word in the script", "scripts/lint.mjs", "!taken(read(root, source)).has(`--${flag}`)", "!read(root, source).includes(`--${flag}`)", "test/lint.test.ts"],
  ["a ceiling may become null", "scripts/lint.mjs", "!(typeof now?.[key] === \"number\" && now[key] <= value)", "!(now?.[key] <= value)", "test/lint.test.ts"],
  ["a file with an accent in its name is not searched for secrets", "scripts/lint.mjs", "\"ls-files\", \"-z\", \"--cached\", \"--others\", \"--exclude-standard\").split(\"\\0\").filter(Boolean)", "\"ls-files\", \"--cached\", \"--others\", \"--exclude-standard\").trim().split(\"\\n\")", "test/lint.test.ts"],
  ["setup accepts a project inside another Git checkout","scripts/setup.mjs","if (realpathSync(root) !== realpathSync(ROOT)) {","if (false) {","test/setup-ownership.test.ts"],
  ["a Viewer reads the page counts", "src/index.ts", "  if (!isAuthor) return lost();\n", "  if (!isAuthor && path !== \"/metrics\") return lost();\n", "test/boards.test.ts"],
  ["raw bytes count as a view", "src/serve.ts", "  if (mode === \"raw\") {\n", "  if (mode === \"raw\") {\n    countView(q, slug);\n", "test/views.test.ts"],
  ["a prefetch counts as a view", "src/serve.ts", " || req.headers.has(\"sec-purpose\")) return;", ") return;", "test/views.test.ts"],
  ["a count outlives the Share it belongs to", "src/store.ts", "SELECT d.slug, ${day}, 1 FROM shares d WHERE d.slug = ${slug} AND ${LIVE}", "SELECT ${slug}, ${day}, 1 WHERE 1", "test/expiry.test.ts"],
  ["a Gated Share's link unfurls too", "src/pages.ts", "meta: prefix === \"p\" && share.public === 1 && card(", "meta: card(", "test/social.test.ts"],
  ["the card image ignores the Share's visibility", "src/index.ts", "store.viewableVersion(cfg.author, card[1]!, null, null)", "store.viewableVersion(cfg.author, card[1]!, null, { email: cfg.author, member: true })", "test/social.test.ts"],
  ["robots.txt opens the whole Instance","src/index.ts",'const ROBOTS = "User-agent: *\\nAllow: /p/\\nDisallow: /\\n";','const ROBOTS = "User-agent: *\\nAllow: /\\n";',"test/api.test.ts"],
  ["the robots application gates robots.txt","scripts/setup.mjs",'policies: [{ name: `htmlgate: ${inst.name} robots bypass`, decision: "bypass", include: [{ everyone: {} }] }],','policies: [{ name: `htmlgate: ${inst.name} robots bypass`, decision: "allow", include: [{ everyone: {} }] }],',"test/operator.test.ts"],
  ["anonymous views skip the view limit", "src/serve.ts", "if ((await limit.limit({ key })).success) await", "await", "test/views.test.ts"],
  ["the view limit ignores the address", "src/serve.ts", "  const key = `${network(req.headers.get(\"cf-connecting-ip\") ?? \"\")} ${slug}`;", "  const key = slug;", "test/views.test.ts"],
  ["the view limit ignores the Share", "src/serve.ts", "  const key = `${network(req.headers.get(\"cf-connecting-ip\") ?? \"\")} ${slug}`;", "  const key = network(req.headers.get(\"cf-connecting-ip\") ?? \"\");", "test/views.test.ts"],
  ["the cap forgets a stored site's index", "src/store.ts", "const COST = sql`MAX(size + LENGTH(CAST(COALESCE(files, '') AS BLOB)), ${FLOOR})`;", "const COST = sql`MAX(size, ${FLOOR})`;", "test/storage-cost.test.ts"],
  ["stored empty Versions count nothing", "src/store.ts", "const COST = sql`MAX(size + LENGTH(CAST(COALESCE(files, '') AS BLOB)), ${FLOOR})`;", "const COST = sql`(size + LENGTH(CAST(COALESCE(files, '') AS BLOB)))`;", "test/storage-cost.test.ts"],
  ["a publish reserves room for its zip alone","src/store.ts","const costOf = (size: number, files: string | null) => Math.max(size + new TextEncoder().encode(files ?? \"\").length, VERSION_FLOOR);","const costOf = (size: number, files: string | null) => Math.max(size, VERSION_FLOOR);","test/storage-cost.test.ts"],
  ["an empty publish reserves no room","src/store.ts","const costOf = (size: number, files: string | null) => Math.max(size + new TextEncoder().encode(files ?? \"\").length, VERSION_FLOOR);","const costOf = (size: number, files: string | null) => size + new TextEncoder().encode(files ?? \"\").length;","test/storage-cost.test.ts"],
  ["revoke-all leaves Access sign-ins open", "scripts/token.mjs", "[[\"Account\", checkAccount], [\"Your team session\", endTeamSession], [\"Access sign-ins\", revokeSessions], [\"Tokens\", revokeTokens], [\"Ticket key\", rotateTicketKey]]", "[[\"Account\", checkAccount], [\"Your team session\", endTeamSession], [\"Tokens\", revokeTokens], [\"Ticket key\", rotateTicketKey]]", "test/token-revoke-all.test.ts"],
  ["revoke-all leaves the Author's team session alive", "scripts/token.mjs", "[[\"Account\", checkAccount], [\"Your team session\", endTeamSession], [\"Access sign-ins\", revokeSessions], [\"Tokens\", revokeTokens], [\"Ticket key\", rotateTicketKey]]", "[[\"Account\", checkAccount], [\"Access sign-ins\", revokeSessions], [\"Tokens\", revokeTokens], [\"Ticket key\", rotateTicketKey]]", "test/token-revoke-all.test.ts"],
  ["the view limit keys IPv6 by full address", "src/serve.ts", "  if (!address.includes(\":\")) return address;", "  return address;", "test/views.test.ts"],
  ["revoke-all ends Access sign-ins last", "scripts/token.mjs", "[[\"Account\", checkAccount], [\"Your team session\", endTeamSession], [\"Access sign-ins\", revokeSessions], [\"Tokens\", revokeTokens], [\"Ticket key\", rotateTicketKey]]", "[[\"Account\", checkAccount], [\"Your team session\", endTeamSession], [\"Tokens\", revokeTokens], [\"Ticket key\", rotateTicketKey], [\"Access sign-ins\", revokeSessions]]", "test/token-revoke-all.test.ts"],
  ["revoke-all ends the team session after the sign-ins it renews", "scripts/token.mjs", "[[\"Account\", checkAccount], [\"Your team session\", endTeamSession], [\"Access sign-ins\", revokeSessions], [\"Tokens\", revokeTokens], [\"Ticket key\", rotateTicketKey]]", "[[\"Account\", checkAccount], [\"Access sign-ins\", revokeSessions], [\"Your team session\", endTeamSession], [\"Tokens\", revokeTokens], [\"Ticket key\", rotateTicketKey]]", "test/token-revoke-all.test.ts"],
  ["revoke-all skips the account check", "scripts/token.mjs", "[[\"Account\", checkAccount], [\"Your team session\", endTeamSession], [\"Access sign-ins\", revokeSessions], [\"Tokens\", revokeTokens], [\"Ticket key\", rotateTicketKey]]", "[[\"Your team session\", endTeamSession], [\"Access sign-ins\", revokeSessions], [\"Tokens\", revokeTokens], [\"Ticket key\", rotateTicketKey]]", "test/token-revoke-all.test.ts"],
  ["revoke-all's account step checks nothing", "scripts/token.mjs", 'const accountId = checkSameAccount(wranglerWho(), cf("auth", "whoami"), process.env);', 'const accountId = "account-control";', "test/setup-ownership.test.ts"],
  ["setup adopts unknown bootstrap storage", "scripts/setup.mjs", "if ((db && !proof.databaseId) || (existingBucket && !proof.bucket)) {", "if (false) {", "test/setup-ownership.test.ts"],
  ["setup trusts a stale bootstrap receipt", "scripts/setup.mjs", "    if (receipt !== undefined) checkStorageProof(receipt, accountId, db, existingBucket, \"receipt\", inst.r2Jurisdiction);\n", "", "test/setup-ownership.test.ts"],
  ["revoke-all ignores the active Access audience", "scripts/token.mjs", "requireAppAudience: true, guestAudience:", "requireAppAudience: false, guestAudience:", "test/setup-ownership.test.ts"],
  ["single revocation reports unknown IDs as revoked", "scripts/token.mjs", 'else throw new Error(`No token ${arg} exists.`);', 'else console.log(`Token ${arg} revoked.`);', "test/workerd.test.ts"],
  ["Instance ownership ignores the bucket jurisdiction", "scripts/setup.mjs", 'jurisdiction === undefined || jurisdiction === "default";', 'true;', "test/setup-ownership.test.ts"],
  ["revoke-all accepts an unexpected Access acknowledgement", "scripts/token.mjs", "if (!ACCEPTED[kind].includes(answer))", "if (false)", "test/setup-ownership.test.ts"],
  ["revoke-all takes false from Cloudflare for an end", "scripts/token.mjs", "users: [\"true\"]", "users: [\"true\", \"false\"]", "test/setup-ownership.test.ts"],
  ["revoke-all takes true from Cloudflare for a failure", "scripts/token.mjs", "users: [\"true\"]", "users: [\"\"]", "test/setup-ownership.test.ts"],
  ["revoke-all takes for the end of a team session what Cloudflare says of an application", "scripts/token.mjs", "users: [\"true\"]", "users: [\"true\", \"\", \"{}\"]", "test/setup-ownership.test.ts"],
  ["revoke-all takes for the end of the sign-ins what Cloudflare says of a person", "scripts/token.mjs", "applications: [\"\", \"{}\"]", "applications: [\"\", \"{}\", \"true\"]", "test/setup-ownership.test.ts"],
  ["revoke-all takes an empty object about an application for a failure", "scripts/token.mjs", "applications: [\"\", \"{}\"]", "applications: [\"\"]", "test/setup-ownership.test.ts"],
  ["revoke-all ends the session of an Author the deployed Instance does not have", "scripts/setup.mjs", "foldEmail(author.text) !== inst.author", "false", "test/setup-ownership.test.ts"],
  ["revoke-all takes no text from cf for a failure", "scripts/token.mjs", "applications: [\"\", \"{}\"]", "applications: [\"{}\"]", "test/setup-ownership.test.ts"],
  ["a refusal for one application leaves the other's sign-ins as they are", "scripts/token.mjs", "refused.push(`${name}: ${e.message}`);", "throw e;", "test/setup-ownership.test.ts"],
  ["revoke-all does not say what someone else's lost device needs besides", "scripts/token.mjs", " so for their lost device run `pnpm exec cf zero-trust access users revoke --email <email> --force`, and then this again\"", "\"", "test/setup-ownership.test.ts"],
  ["revoke-all ends the team session of someone else", "scripts/token.mjs", "--email=${inst.author}`", "--email=${inst.allowlist.at(-1)}`", "test/setup-ownership.test.ts"],
  ["cf asks before it ends a person's session, and no one can answer", "scripts/setup.mjs", "[\"delete\", \"revoke\", \"revoke-tokens\"]", "[\"delete\", \"revoke-tokens\"]", "test/setup-ownership.test.ts"],
  ["a failed step of revoke-all keeps the next ones from running", "scripts/token.mjs", "if (step === checkAccount) {", "if (true) {", "test/token-revoke-all.test.ts"],
  ["revoke-all goes on without knowing whose Instance it is", "scripts/token.mjs", "        failed.push(\"No other step ran.\");\n        break;\n", "        failed.push(\"No other step ran.\");\n", "test/token-revoke-all.test.ts"],
  ["revoke-all accepts a missing D1 change count", "scripts/token.mjs", "!Number.isSafeInteger(count) || count < 0", "false", "test/setup-ownership.test.ts"],
  ["a zip directory may carry compressed content", "src/zip.ts", "if (isDir && (size !== 0 || (csize !== 0 && csize !== 2)))", "if (isDir && size !== 0)", "test/zip.test.ts"],
  ["skipped macOS zip entries bypass deflate verification", "src/zip.ts", "if (!e.isDir || e.csize > 0) {\n      if (e.method === 0) verifyStored(zip, e);\n      else deflated.push(e);", "if ((!e.isDir || e.csize > 0) && !(EXTRAS.test(e.path) && e.method === 8)) {\n      if (e.method === 0) verifyStored(zip, e);\n      else deflated.push(e);", "test/zip.test.ts"],
  ["a macOS zip symlink bypasses mode checks", "src/zip.ts", "const type = u16(at + 40) & 0o170000;", "const type = u16(at + 4) >> 8 === 3 ? u16(at + 40) & 0o170000 : 0;", "test/zip.test.ts"],
  ["a zip may prepend polyglot bytes before entry 0", "src/zip.ts", "  let at = 0;\n  for (const e of [...entries]", "  let at = Math.min(...entries.map((e) => e.start));\n  for (const e of [...entries]", "test/past-bugs.test.ts"],
  ["a zip may smuggle an Info-ZIP Unicode Path extra header", "src/zip.ts", "if (u16(at) === EXTRA_UNICODE_PATH) throw", "if (false) throw", "test/zip.test.ts"],
  ["MIME lookup uses a pollutable object prototype", "src/http.ts", "const TYPES: Record<string, string> = Object.assign(Object.create(null) as Record<string, string>, {", "const TYPES: Record<string, string> = Object.assign({}, {", "test/past-bugs.test.ts"],
  ["responses lose Cross-Origin-Opener-Policy", "src/http.ts", '"cross-origin-opener-policy": "same-origin",', "", "test/viewer.test.ts"],
  ["pages lose X-Frame-Options", "src/http.ts", "\"content-security-policy\": csp, \"x-frame-options\": \"DENY\" }", "\"content-security-policy\": csp }", "test/viewer.test.ts"],
  ["deeply nested JSON skips shape validation", "src/api.ts", "if (depth > MAX_JSON_DEPTH || tokens > maxStruct) {", "if (tokens > maxStruct) {", "test/api.test.ts"],
  ["complex non-CAS JSON skips token count validation", "src/api.ts", "if (!fieldsOnly && rec.kind !== \"site_cas\" && tokens > MAX_JSON_STRUCT) {", "if (false) {", "test/api.test.ts"],
  ["the CLI reads a symlinked project config", "packages/cli/src/config.ts", "  await refuseLink(dirname(path));\n  await refuseLink(path);\n", "", "test/cli-config.test.ts"],
  ["expired trash rows drop VERSION_FLOOR in quota calculation", "src/store.ts", "SELECT v.body_key, MAX(v.size, ${FLOOR}),", "SELECT v.body_key, v.size,", "test/storage-cost.test.ts"],
  ["a revoked token's new Share still lands", "src/store.ts", "WHERE ${every(alive(by), taken)}", "WHERE ${every(taken)}", "test/past-bugs.test.ts"],
  ["a revoked token's field change still lands", "src/store.ts", "every(reach(by), alive(by), ", "every(reach(by), ", "test/past-bugs.test.ts"],
  ["a sign-in from before revoke-all still mints a token", "src/store.ts", "WHERE ${signedIn(signedInAt)} RETURNING id`,", "WHERE 1 RETURNING id`,", "test/revoke-in-flight.test.ts"],
  ["revoke-all records its time after revoking the tokens", "scripts/token.mjs", "    `INSERT INTO revocations (id, at) VALUES (1, ${CLOCK}) ON CONFLICT (id) DO UPDATE SET at = MAX(at, excluded.at)`,\n    `UPDATE tokens SET revoked_at = ${now} WHERE revoked_at IS NULL`,", "    `UPDATE tokens SET revoked_at = ${now} WHERE revoked_at IS NULL`,\n    `INSERT INTO revocations (id, at) VALUES (1, ${CLOCK}) ON CONFLICT (id) DO UPDATE SET at = MAX(at, excluded.at)`,", "test/revoke-in-flight.test.ts"],
  ["revoke-all never records its time on the deployed database", "scripts/token.mjs", "          d1(marker, inst, flags, targetConfig);\n", "", "test/setup-ownership.test.ts"],
  ["a sign-in without an issue time mints a token before any revoke-all", "src/store.ts", "(${issued} > 0 AND NOT EXISTS", "(${issued} > -1 AND NOT EXISTS", "test/revoke-in-flight.test.ts"],
  ["setup accepts a configured email whose non-ASCII capital orphans its 0.1.24 rows", "scripts/setup.mjs", "if (folded !== folded.toLowerCase()) throw", "if (false) throw", "test/operator.test.ts"],
  ["a failed local revoke-all's retry targets the deployed Instance", "scripts/token.mjs", '${local ? ` --local --persist-to ${quote(persistTo)}` : ""}', "", "test/token-revoke-all.test.ts"],
  ["revoke-all trusts a new ticket key while an old version stays deployed", "scripts/token.mjs", "if (trigger !== \"secret\" || after.length !== 1 || after[0].percentage !== 100 || before.has(after[0].version_id)) {", "if (false) {", "test/setup-ownership.test.ts"],
  ["revoke-all trusts a rollout that races the new ticket key", "scripts/token.mjs", "if (trigger !== \"secret\" || after.length", "if (after.length", "test/setup-ownership.test.ts"],
  ["setup runs a cf found on PATH", "scripts/setup.mjs", "JSON.parse(sh(CF, cfArgs(args)))", "JSON.parse(sh(\"cf\", cfArgs(args)))", "test/setup-ownership.test.ts"],
  ["setup creates its storage with a cf found on PATH", "scripts/setup.mjs", "const out = sh(CF, [...args, \"--name\", name]);", "const out = sh(\"cf\", [...args, \"--name\", name]);", "test/setup-ownership.test.ts"],
  ["revoke-all trusts a new ticket key beside another deployed version", "scripts/token.mjs", "|| after.length !== 1 ||", "||", "test/setup-ownership.test.ts"],
  ["revoke-all trusts a new ticket key serving part of the traffic", "scripts/token.mjs", "|| after[0].percentage !== 100 ||", "||", "test/setup-ownership.test.ts"],
  ["revoke-all trusts a version from before the new ticket key", "scripts/token.mjs", " || before.has(after[0].version_id)) {", ") {", "test/setup-ownership.test.ts"],
  ["a sign-in email folds Unicode onto an Allowlisted address", "src/email.ts", "raw.replace(", "raw.trim().toLowerCase().replace(", "test/viewer.test.ts"],
  ["a sign-in without an issue time counts as new", "src/access.ts", 'typeof payload.iat === "number" ? payload.iat * 1000 : 0', 'typeof payload.iat === "number" ? payload.iat * 1000 : Number.MAX_SAFE_INTEGER', "test/revoke-in-flight.test.ts"],
  ["a revoked token can still revoke another token", "src/store.ts", "revoke(author, id, now, alive(by))", "revoke(author, id, now, raw(\"1\"))", "test/past-bugs.test.ts"],
  ["a failed write by a revoked token reports its cause", "src/api.ts", "  if (!live) return fail(401, \"unauthorized\", \"This token was revoked.\");\n", "", "test/revoke-in-flight.test.ts"],
  ["a revoked token's write reports its cause when the token check fails", "src/api.ts", 'if (live === null) return fail(503, "busy", "The Instance could not check this token. Try again.");', "if (live === null) return failure();", "test/revoke-in-flight.test.ts"],
  ["one long cell pads every row of the CLI table", "packages/cli/src/bin.ts", "Math.min((r[i] ?? \"\").length, MAX_COLUMN_WIDTH)", "(r[i] ?? \"\").length", "test/cli-answers.test.ts"],
  ["the CLI list keeps rows without a total cap", "packages/cli/src/bin.ts", "if (chars > MAX_LIST_CHARS) throw", "if (false) throw", "test/cli-answers.test.ts"],
  ["the CLI accepts nested Share metadata", "packages/cli/src/api.ts", "if (v.metadata !== undefined && !isStringRecord(v.metadata)) throw badShape(\"a Share\");", "", "test/cli-answers.test.ts"],
  ["dueNow skips refreshing the trash CAS nonce", "src/store.ts", ", nonce = excluded.nonce`;", "`;", "test/store-races.test.ts"],
  ["setup gate redirect check accepts embedded userinfo", "scripts/setup.mjs", "  if (to.username || to.password) return false;\n", "", "test/operator.test.ts"],
  ["long UTF-8 site tickets fail on /f/", "src/index.ts", "const TICKET_FILE = /^\\/f\\/([A-Za-z0-9_-]{40,1536})\\/(.*)$/;", "const TICKET_FILE = /^\\/f\\/([A-Za-z0-9_-]{40,1024})\\/(.*)$/;", "test/sites.test.ts"],
  ["a sign-in whose time is no real instant passes revoke-all", "src/store.ts", "const issued = Number.isFinite(at) ? at : 0;", "const issued = at;", "test/erase.test.ts"],
  ["the token form takes more days than the Instance allows", "src/index.ts", "const maxDays = cfg.maxExpiryDays ?? MAX_EXPIRY_DAYS;", "const maxDays = MAX_EXPIRY_DAYS;", "test/instance-policy.test.ts"],
  ["maximum expiry days ceiling is ignored in the API", "src/api.ts", "(maxDays ?? MAX_EXPIRY_DAYS) * DAY_MS", "MAX_EXPIRY_DAYS * DAY_MS", "test/instance-policy.test.ts"],
  ["never expiry passes when maximum expiry days is set", "src/api.ts", "const badNull = at === null && maxDays !== undefined;", "const badNull = false;", "test/instance-policy.test.ts"],
  ["defaultVisibility private creates a gated Share instead", "src/api.ts", "readScope: c.cfg.defaultVisibility === \"private\" ? \"private\" : null", "readScope: null", "test/instance-policy.test.ts"],
  ["EXPIRY_DAYS above MAX_EXPIRY_DAYS is accepted", "src/config.ts", "if (maxExpiryDays !== undefined && (expiryDays === 0 || expiryDays > maxExpiryDays)) return null;", "if (false) return null;", "test/config.test.ts"],
  ["invalid DEFAULT_VISIBILITY is accepted", "src/config.ts", 'if (rawDefaultVis !== "gated" && rawDefaultVis !== "private") return null;', "if (false) return null;", "test/config.test.ts"],
  ["empty DEFAULT_VISIBILITY silently falls back to gated", "src/config.ts", "if (env.DEFAULT_VISIBILITY !== undefined) {", 'if (env.DEFAULT_VISIBILITY !== undefined && env.DEFAULT_VISIBILITY.trim() !== "") {', "test/past-bugs.test.ts"],
  ["PUT without expires_at keeps legacy expiry above maxExpiryDays", "src/store.ts", "const kept = maxAt === undefined ? raw(\"expires_at\") : sql`MIN(COALESCE(expires_at, ${maxAt}), ${maxAt})`;", "const kept = raw(\"expires_at\");", "test/instance-policy.test.ts"],
  ["a capability pinned to one Share lists them all", "src/capability.ts", "  slug: chain.find(({ body }) => body.slug !== undefined)?.body.slug ?? null,\n", "  slug: null as string | null,\n", "test/token-scopes.test.ts"],
  ["a capability narrowed to a publisher lists what others published", "src/capability.ts", "  ownOnly: chain.some(({ body }) => body.role === \"publisher\"),\n", "  ownOnly: false,\n", "test/token-scopes.test.ts"],
  ["a token pinned to one Share makes another by cloning it", "src/api.ts", "  notPinned(c);\n  const raw = await readCapped(req, MAX_FIELDS_BYTES);\n", "  const raw = await readCapped(req, MAX_FIELDS_BYTES);\n", "test/token-scopes.test.ts"],
  ["the token page's own choice lets a publisher write Public Shares", "src/index.ts", "(publicWrite !== \"0\" && role === \"full\")", "publicWrite !== \"0\"", "test/token-scopes.test.ts"],
  ["a session with the whole Access team signs in", "src/access.ts", "    if (payload.type !== undefined && payload.type !== \"app\") return null;\n", "", "test/viewer.test.ts"],
  ["a sign-in token of any length is read", "src/access.ts", "const MAX_JWT_BYTES = 8192;", "const MAX_JWT_BYTES = 8192_000;", "test/viewer.test.ts"],
  ["a failed read answers 500 to a token that is none", "src/store.ts", "      if (!(await this.first(find))) return { token: null, found: reads.map(() => []) as unknown[] as Rows<T> };\n", "", "test/past-bugs.test.ts"],
  ["30 days of views are 31", "src/index.ts", "dayFrom(Date.now(), -29)", "dayFrom(Date.now(), -30)", "test/views.test.ts"],
  ["the landing notes a referrer that is no website", "site/src/worker.ts", "if (ref.protocol === \"https:\" || ref.protocol === \"http:\") from", "from", "test/site.test.ts"],
  ["the CLI follows a list that never ends", "packages/cli/src/bin.ts", "const MAX_LIST_PAGES = 500;", "const MAX_LIST_PAGES = 500_000;", "test/cli-answers.test.ts"],
  ["a scoped token updates an already-Public Share without allowPublicWrite", "src/store.ts", "!by.allowPublicWrite && !closes && raw(\"d.public = 0\")", "false", "test/token-scopes.test.ts"],
  ["an expired token still passes auth", "src/store.ts", "k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > ${CLOCK})`;", "k.revoked_at IS NULL`;", "test/past-bugs.test.ts"],
  ["an expired token still fails-open at commit", "src/store.ts", "  by.expiresAt !== null && sql`${by.expiresAt} > ${CLOCK}`,\n", "", "test/cas-blobs.test.ts"],
  ["a slug_writer token probes another Share's existence", "src/api.ts", "at[0] !== c.token.shareSlug) throw notFound();", "at[0] !== c.token.shareSlug) throw new HttpError(403, \"forbidden\", \"Denied.\");", "test/token-scopes.test.ts"],
  ["a capability chain skips Ed25519 link verification", "src/capability.ts", "Promise.all(checks.map(([pk, sig, msg]) => signedBy(pk, sig, msg)))", "Promise.resolve(checks.map(() => true))", "test/capability-tokens.test.ts"],
  ["a capability skips leaf signature verification", "src/capability.ts", "signedBy(key, cap.sig, message)", "Promise.resolve(Boolean(message))", "test/capability-tokens.test.ts"],
  ["raw delegatable capability key is accepted directly over HTTP", "src/api.ts", "refused: raw.startsWith(\"hgcap1d.\")", "refused: false", "test/capability-tokens.test.ts"],
  ["the CLI prints capability tokens unredacted", "packages/cli/src/bin.ts", ".replace(/hgcap1[dpb]\\.[A-Za-z0-9_.-]+/g, \"hgcap1…\")", "", "test/capability-tokens.test.ts"],
  ["putBlob accepts unverified SHA-256 bytes", "src/api.ts", "  if (actual !== sha256) {\n    throw new HttpError(400, \"sha256_mismatch\", \"Uploaded bytes do not match the requested SHA-256 digest.\");\n  }", "", "test/cas-blobs.test.ts"],
  ["publisher token bypasses anti-oracle scope in checkBlobs", "src/store.ts", "  grantScope(by) !== null && sql`(EXISTS (", "  false && sql`(EXISTS (", "test/cas-blobs.test.ts"],
  ["cloned Share skips gated read_scope and stays open to source public flag", "src/store.ts", "${p.tags ?? \"{}\"}, 0, ${p.readScope", "${p.tags ?? \"{}\"}, 1, ${p.readScope", "test/cas-blobs.test.ts"],
  ["addVersion ignores If-Match expectedVersion fence", "src/store.ts", "expected !== undefined && sql`d.latest_version = ${expected}`", "false", "test/store-races.test.ts"],
  ["by-key skips live check on share_keys resolution", "src/store.ts", "WHERE ${byAuthor(author)} AND d.slug = (SELECT slug FROM share_keys", "WHERE d.author = ${author} AND d.slug = (SELECT slug FROM share_keys", "test/named-keys-and-etag.test.ts"],
  ["a page that gzip cannot shrink is refused at the size limit", "src/api.ts", "readCappedBytes(req, max + (max >> 10))", "readCappedBytes(req, max)", "test/raw-html.test.ts"],
  ["an encoding in capitals is not read as gzip", "src/api.ts", "?.toLowerCase() === \"gzip\"", " === \"gzip\"", "test/raw-html.test.ts"],
  ["a page in gzip inflates past the size limit", "src/api.ts", "await readStreamBytes(inflateUpload(sent, \"gzip\"), max);", "await readStreamBytes(inflateUpload(sent, \"gzip\"), Infinity);", "test/raw-html.test.ts"],
  ["the CLI never sends gzip", "packages/cli/src/api.ts", "const gzip = this.readsGzip ? packed : null;", "const gzip = null as Uint8Array | null;", "test/cli-site.test.ts"],
  ["an older Instance's refusal of gzip ends the publish", "packages/cli/src/api.ts", "if (gzip && res.status === 400) {\n        this.readsGzip = false;\n        patient = true;\n      } else if", "if", "test/cli-site.test.ts"],
  ["a page is lost to the write that asked about gzip", "packages/cli/src/api.ts", "        patient = true;\n", "", "test/cli-site.test.ts"],
  ["an Instance that is always busy is asked for ever", "packages/cli/src/api.ts", "for (let waits = 0; ;)", "for (let waits = 0; ; waits++)", "test/cli-site.test.ts"],
  ["X-Htmlgate-Meta smuggling bypasses public field check", "src/api.ts", "const f = parseFields(metaObj, [\"title\", \"description\", \"metadata\", \"expires_at\", \"provenance\"], policy);", "const f = metaObj as Fields;", "test/raw-html.test.ts"],
  ["contentDomain allows management routes", "src/index.ts", "  if (onContentHost) return (await contentHost(q)) ?? page(404, notFoundPage(cfg.language));\n", "", "test/content-domain.test.ts"],
  ["contentDomain frame-ancestors drop primaryDomain", "src/serve.ts", "  cfg.contentDomain ? { ...headers, \"content-security-policy\": `${headers[\"content-security-policy\"]} https://${cfg.primaryDomain}` } : headers;", "  headers;", "test/content-domain.test.ts"],
  ["a framed body waits for D1 before R2 is asked", "src/serve.ts", "const begun = mode === \"raw\" ? early(q, slug) : null;", "const begun = null;", "test/route-costs.test.ts"],
  ["the settings page loads the boards' style sheet", "src/pages.ts", "{ style: STYLES.settings, script:", "{ style: STYLES.home, script:", "test/route-costs.test.ts"],
  ["the home explains itself for ever", "src/pages.ts", "const learning = total < 10;", "const learning = true;", "test/home.test.ts"],
  ["a folded group gives every column a second handle", "src/ui/board.ts", ".hg-th:not(:has(.hg-resizer))", ".hg-th", "test/boards.test.ts"],
  ["the object that an address names is served in place of D1's", "src/serve.ts", "if (begun?.key === at.key) body = await begun.body;", "if (begun) body = await begun.body;", "test/content-domain.test.ts"],
  ["a head start that fails is an error to the reader", "src/serve.ts", "object?.body ?? null, () => null)", "object?.body ?? null)", "test/content-domain.test.ts"],
  ["a browser that kept a page costs a read of R2", "src/serve.ts", "if (!name || req.headers.has(\"if-none-match\") || !OBJECT_NAME.test(name)) return null;", "if (!name || !OBJECT_NAME.test(name)) return null;", "test/content-domain.test.ts"],
  ["publisher delegated to slug_writer drops ownerTokenOnly", "src/capability.ts", "ownerTokenOnly: parent.ownerTokenOnly || role === \"publisher\"", "ownerTokenOnly: false", "test/capability-tokens.test.ts"],
  ["a token barred from Public Shares may open one", "src/api.ts", "  if (!token.allowPublicWrite) throw new HttpError(403, \"forbidden\", \"This token cannot make a Share Public.\");\n", "  void token;\n", "test/token-scopes.test.ts"],
  ["restricted token mounts out-of-scope CAS blob", "src/store.ts", "WHERE b.r2_key = f.value ->> 0 AND ${usable(p.author, by)}", "WHERE b.r2_key = f.value ->> 0", "test/cas-blobs.test.ts"],
  ["named-key If-Match accepts cross-slug bare version", "src/api.ts", "return im.tags.some((t) => t.version === currentVersion && (t.slug === slug || (!requireSlug && t.slug === null)));", "return im.tags.some((t) => t.version === currentVersion && (t.slug === slug || t.slug === null));", "test/named-keys-and-etag.test.ts"],
  ["scoped token stored with legacy bare digest", "src/store.ts", "${limited ? `scoped:${digest}` : digest}", "${digest}", "test/token-scopes.test.ts"],
  ["past: a version commit no longer re-checks the token", "src/store.ts", "every(ours(author, slug), may(by), expected", "every(ours(author, slug), reach(by), expected", "test/past-bugs.test.ts"],
  ["past: the cap is not checked", "src/store.ts", "+ ${cost} <= ${limit}`;", "+ ${cost} * 0 <= ${limit}`;", "test/past-bugs.test.ts"],
  ["past: expiry cleanup keeps the view counts", "src/store.ts", "      ...[\"share_keys\", \"share_views\"].map(", "      ...[\"share_keys\"].map(", "test/past-bugs.test.ts"],
  ["past: a signed-out visitor is served a Share that is not Public", "src/store.ts", ": raw(\"d.public = 1\");", ": raw(\"1\");", "test/past-bugs.test.ts"],
  ["past: a recipient is folded beyond ASCII", "src/api.ts", "emails.map(foldEmail)", "emails.map((email) => email.trim().toLowerCase())", "test/past-bugs.test.ts"],
  ["blanks inside an email are read again from each of them", "src/email.ts", "(?<![ \\t])[ \\t]+$", "[ \\t]+$", "test/patterns.test.ts"],
  ["past: an email is folded beyond ASCII", "src/email.ts", ".replace(/[A-Z]/g, (letter) => letter.toLowerCase())", ".toLowerCase()", "test/past-bugs.test.ts"],
  ["past: a blank lifetime policy is ignored", "src/config.ts", "if (env.MAX_EXPIRY_DAYS !== undefined) {", "if (env.MAX_EXPIRY_DAYS?.trim()) {", "test/past-bugs.test.ts"],
  ["past: a write does not clamp an older expiry to the policy", "src/api.ts", "const maxAt = policy.maxExpiryDays !== undefined ? now + policy.maxExpiryDays * DAY_MS : undefined;", "const maxAt: number | undefined = undefined;", "test/past-bugs.test.ts"],
  ["past: an email with a control character is accepted", "src/email.ts", "EMAIL.test(email) && !/[\\p{Cc}\\p{Cf}]/u.test(email);", "EMAIL.test(email);", "test/past-bugs.test.ts"],
  ["past: updated_at moves on any settings edit", "src/store.ts", "updated_at: tags && now,", "updated_at: now,", "test/past-bugs.test.ts"],
  ["past: the board searches the stored tags text", "src/store.ts", "EXISTS (SELECT 1 FROM json_each(d.tags) j WHERE ${holds(text, \"j.key\", \"j.value\")})", "${holds(text, \"d.tags\")}", "test/past-bugs.test.ts"],
  ["past: a multi-byte email's ticket is refused", "src/ticket.ts", "const MAX_SEALED = 1536;", "const MAX_SEALED = 1024;", "test/past-bugs.test.ts"],
  ["past: a non-canonical spelling is a ticket key", "src/ids.ts", "return toBase64url(bytes) === s ? bytes : null;", "return bytes;", "test/past-bugs.test.ts"],
  ["past: a capped reader returns a body over the cap", "src/http.ts", "if (size > max) return null;", "if (size > max * 2) return null;", "test/past-bugs.test.ts"],
  ["past: a dotfile takes a content type from its name", "src/http.ts", "dot > slash + 1 ?", "dot > slash ?", "test/past-bugs.test.ts"],
  ["a page's comments are read again from each that never ends", "src/print.ts", "(?:-?>|[^]*?(?:--!?>|$))", "[^]*?-->", "test/patterns.test.ts"],
  ["past: a comment that a browser has ended goes on in the print view", "src/print.ts", "(?:-?>|[^]*?(?:--!?>|$))", "[^]*?(?:-->|$)", "test/past-bugs.test.ts"],
  ["past: the print tag lands inside a quoted attribute", "src/print.ts", "(?:[^>\"']|\"[^\"]*\"|'[^']*')*>", "[^>]*>", "test/past-bugs.test.ts"],
  ["past: a zip may hide bytes between its entries", "src/zip.ts", "    if (e.start > at) throw stray();\n", "", "test/past-bugs.test.ts"],
  ["past: a file that is also a folder is accepted", "src/zip.ts", "if (seen.has(path.slice(0, slash))) throw", "if (false) throw", "test/zip.test.ts"],
  ["a zip that points past its end is an internal error", "src/zip.ts", "    if (at + size > zip.length) throw damaged();\n", "", "test/zip.test.ts"],
  ["a zip's data descriptor may disagree with its directory", "src/zip.ts", "if (!signed && !follows(end)) throw", "if (false) throw", "test/zip.test.ts"],
  ["a file that inflates past its size is inflated to its end", "src/zip.ts", "      if (size > e.size) {\n        await reader.cancel().catch(() => {});\n        break;\n      }\n", "", "test/zip.test.ts"],
  ["an upload is inflated in one step", "src/zip.ts", "      out.enqueue(bytes.subarray(at, at + 1024));\n      at += 1024;\n", "      out.enqueue(bytes);\n      at = bytes.length;\n", "test/zip.test.ts"],
  ["a folder's list may give a type with a line break in it", "src/zip.ts", "(?:[ \\t]*;[ \\t]*charset", "(?:\\s*;\\s*charset", "test/zip.test.ts"],
  ["a zip is built from a file of another size", "src/zip.ts", "if (body?.length !== file.size) {", "if (!body) {", "test/zip.test.ts"],
  ["past: the wrapper folder counts against a path's length", "src/zip.ts", "  checkFiles(files.map((e) => e.path), \"zip\");\n", "  checkFiles(entries.map((e) => e.path).concat(\"index.html\"), \"zip\");\n", "test/past-bugs.test.ts"],
  ["past: a request path is not normalized", "src/zip.ts", "const path = decoded.join(\"/\").normalize(\"NFC\");", "const path = decoded.join(\"/\");", "test/past-bugs.test.ts"],
  ["past: the CLI prints a server's control characters", "packages/cli/src/bin.ts", "const printable = (s: string) => s.replace(/[\\u0000-\\u0008\\u000b-\\u001f\\u007f-\\u009f\\u061c\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069]/g, \"\");", "const printable = (s: string) => s;", "test/past-bugs.test.ts"],
  ["past: a server's newline starts another line of CLI output", "packages/cli/src/bin.ts", "const cell = (s: string) => s.replace(/[\\t\\n]/g, \" \");", "const cell = (s: string) => s;", "test/past-bugs.test.ts"],
  ["past: an attenuation may outlive the link before it", "src/capability.ts", "  if (parent.expiresAt !== null && expiresAt! > parent.expiresAt) return null;\n", "", "test/past-bugs.test.ts"],
  ["a revoked token hears that a file is stored", "src/store.ts", "AND ${KEPT} AND ${alive(by)}`;", "AND ${KEPT}`;", "test/past-bugs.test.ts"],
  ["a publisher reads the addresses of a Share's readers", "src/api.ts", "token.role === \"full\" ? settings : { ...settings, emails: [] }", "token ? settings : { ...settings, emails: [] }", "test/token-scopes.test.ts"],
  ["an empty PATCH tells a live token whether the Share exists", "src/api.ts", "  if (Object.keys(f).length === 0) throw new HttpError(400, \"invalid_arg\", \"PATCH needs title, description, metadata or expires_at.\");\n", "  found(await store.share(cfg.author, slug, token));\n  if (Object.keys(f).length === 0) throw new HttpError(400, \"invalid_arg\", \"PATCH needs title, description, metadata or expires_at.\");\n", "test/past-bugs.test.ts"],
  ["past: the board does not find an accented capital", "src/store.ts", "INSTR(${held}, LOWER(${wanted}))", "INSTR(${held}, ${text.toLowerCase()})", "test/past-bugs.test.ts"],
  ["the board finds a letter with an accent in one case only", "src/store.ts", "&& letter.toUpperCase() > \"\\x7f\");", "&& letter.toUpperCase() > \"\\uffff\");", "test/past-bugs.test.ts"],
  ["a long search binds more values than D1 takes", "src/store.ts", "letters.slice(0, 18)", "letters", "test/store-list.test.ts"],
  ["a file a Version holds stays in line to be deleted", "src/store.ts", "  sql`DELETE FROM trash WHERE body_key IN (SELECT r2_key FROM blobs WHERE ${filesOf(picked)})`,\n", "", "test/model-cas.test.ts"],
  ["a file goes while another Share holds it", "src/store.ts", "sql`DELETE FROM blobs WHERE ref_count = 0 AND ${filesOf(gone)}`", "sql`DELETE FROM blobs WHERE ${filesOf(gone)}`", "test/model-cas.test.ts"],
  ["a folder may name a file that is about to be deleted", "src/store.ts", "const KEPT = sql`(b.ref_count > 0 OR EXISTS (SELECT 1 FROM trash WHERE body_key = b.r2_key AND due_at > ${CLOCK}))`;", "const KEPT = sql`(1)`;", "test/model-cas.test.ts"],
  ["past: a stale lock is removed without a second look", "packages/cli/src/config.ts", "if ((await isAbandoned(lock)) && (await removeAbandoned(lock, claim))) continue;", "if (await isAbandoned(lock)) {\n        await unlink(lock).catch(() => {});\n        continue;\n      }", "test/cli-lock.test.ts"],
  ["a lost If-Match race exits as a usage error", "packages/cli/src/errors.ts", "precondition_failed: 9,", "precondition_failed: 7,", "test/named-keys-and-etag.test.ts"],
  ["a path in a diff can forge a line", "packages/cli/src/bin.ts", "`+ ${cell(e.path)} (${e.size} B)`", "`+ ${e.path} (${e.size} B)`", "test/cli-answers.test.ts"],
  ["setup ignores a setting it does not know", "scripts/setup.mjs", "if (unknown.length) throw", "if (false) throw", "test/operator.test.ts"],
  ["the storage cap reaches the Worker in gigabytes", "scripts/setup.mjs", "Math.round(inst.storageLimitGB * 1e9)", "inst.storageLimitGB", "test/operator.test.ts"],
  ["setup reads one page of a cf list as all of it", "scripts/setup.mjs", "if (args.includes(\"list\") && ", "if (false && ", "test/setup-ownership.test.ts"],
  ["a board's address forgets the tags", "src/board.ts", ", ...a.tags.map((tag): [string, string] => [\"tag\", tag]),", ",", "test/boards.test.ts"],
  ["a page past the last one is empty", "src/index.ts", "  if (ask.page <= last) return list;\n", "  return list;\n", "test/boards.test.ts"],
  ["an answer to an older question ends the newer one", "src/ui/board.ts", "  if (running !== mine) return;\n", "", "test/boards.test.ts"],
  ["a board gives up at the first failed request", "src/ui/board.ts", "  if (!answer && !mine.signal.aborted) {", "  if (false) {", "test/boards.test.ts"],
  ["a signed-out Author's rows stay on the screen", "src/ui/board.ts", "  if (answer && !answer.getElementById(\"rows\")) return location.assign(address(query));\n", "", "test/boards.test.ts"],
  ["a board's address does not follow what is asked", "src/ui/board.ts", "  history.replaceState(null, \"\", address(asked));\n", "", "test/boards.test.ts"],
  ["new rows lose the folds and the widths of the ones before them", "src/ui/board.ts", "  dress();\n  if (!part) return;\n", "  if (!part) return;\n", "test/boards.test.ts"],
  ["a conflict does not offer what the other session saved", "src/ui/share-settings.ts", "t.saveError, res?.status === 409);", "t.saveError);", "test/settings-page.test.ts"],
  ["a mode chosen before the script ran is taken as stored", "src/ui/share-settings.ts", "radios.find((r) => r.defaultChecked)!", "radios.find((r) => r.checked)!", "test/settings-page.test.ts"],
  ["a refused form is taken as what is stored", "src/ui/share-settings.ts", "...(!(\"typed\" in form.dataset) && {", "...({", "test/settings-page.test.ts"],
  ["what does not fit in the list is lost", "src/ui/email-tag.ts", "[...invalid, ...over]", "invalid", "test/settings-page.test.ts"],
  ["without the script, a recipient typed beside the list is not saved", "src/share-settings.ts", "[...lines, ...typedEmails(fields.get(\"email\") ?? \"\")]", "lines", "test/settings-page.test.ts"],
  ["a refused form comes back without what was typed", "src/share-settings.ts", "\"large\" : \"invalid\", typed, why:", "\"large\" : \"invalid\", why:", "test/settings-page.test.ts"],
  ["a refused form does not say what to mend", "src/share-settings.ts", "why: typeof wants === \"function\" ? wants : undefined }", "why: undefined }", "test/settings-page.test.ts"],
  ["what the page says of a save is off the screen without the script", "src/pages.ts", "/settings#save\"", "/settings\"", "test/settings-page.test.ts"],
  ["the script takes back that the settings were saved", "src/ui/share-settings.ts", "let saved = status.textContent !== \"\";", "let saved = false;", "test/settings-page.test.ts"],
  ["a refusal pushes its form down", "src/ui/form.css", ".over > * { grid-area: 1 / 1; }\n", "", "test/refused-forms.test.ts"],
  ["a refused save pushes the card below it down", "src/ui/settings.css", "min-block-size: 2lh; ", "", "test/refused-forms.test.ts"],
  ["what was said before shows through a refusal", "src/ui/form.css", ".over > strong:not(:empty) + * { visibility: hidden; }\n", "", "test/refused-forms.test.ts"],
  ["an error names a long value in full, and pushes its field down", "src/ui/email-tag.ts", "[...typed].length > 16 ?", "false ?", "test/language.test.ts"],
  ["a save on its way changes the words of its button, and so its width", "src/ui/share-settings.ts", "  status.className = saved ?", "  form.querySelector(\"#save button\")!.textContent = busy ? t.saving : t.save;\n  status.className = saved ?", "test/refused-forms.test.ts"],
  ["an address is added when its field is left, and the list takes Save away from under the press", "src/ui/share-settings.ts", 'T.input.addEventListener("keydown"', 'E.input.addEventListener("blur", () => { if (E.input.value.trim()) addEmails(); });\nT.input.addEventListener("keydown"', "test/refused-forms.test.ts"],
  ["Save says nothing where the person is when a field above is wrong", "src/ui/share-settings.ts", "return wrong.input.focus();", "return;", "test/refused-forms.test.ts"],
  ["a press on the words of a refusal opens its link", "src/ui/settings.css", ".hg-settings-actions a { padding-block-end:", ".hg-settings-actions a { padding-block:", "test/language.test.ts"],
  ["a screen reader learns of a refusal's place only when it is filled", "src/ui/form.css", ".over > strong { color: var(--danger); }", ".over > strong { color: var(--danger); }\n.over > strong:empty { display: none; }", "test/refused-forms.test.ts"],
  ["where no script runs, a refused save has too little room for its reason", "src/ui/settings.css", "@media (scripting: none) and (max-width: 48rem) { .hg-settings-actions .over { min-block-size: 4lh; } }\n", "", "test/language.test.ts"],
  ["a refused erase form comes back without the list's script", "src/pages.ts", "!(note && \"confirm\" in note) && SCRIPTS.board", "!note && SCRIPTS.board", "test/refused-forms.test.ts"],
  ["a refused token form comes back without the list's script", "src/pages.ts", "!(note && \"token\" in note) && SCRIPTS.board", "!note && SCRIPTS.board", "test/refused-forms.test.ts"],
  ["a refused form comes back beside another list than it was sent from", "src/index.ts", "(from && from.pathname === path ? from : url)", "url", "test/refused-forms.test.ts"],
  ["a page that answered a form is taken for the list whose address it has", "src/index.ts", "from && from.pathname === path ? from", "from && from.search ? from", "test/refused-forms.test.ts"],
  ["a form refused twice comes back beside another list than it was sent from", "src/pages.ts", "action=\"/tokens/new${query && `?${query}`}\"", "action=\"/tokens/new\"", "test/refused-forms.test.ts"],
  ["an erase refused after its question comes back beside another list", "src/pages.ts", "action=\"/erase${asked}#erase\" class=\"actions\"", "action=\"/erase#erase\" class=\"actions\"", "test/refused-forms.test.ts"],
  ["a revoke refused twice comes back beside another list", "src/board.ts", "/revoke${query && `?${query}`}", "/revoke", "test/refused-forms.test.ts"],
  ["on the page that refused a form, the list asks the form's address", "src/ui/board.ts", "=> form.action + (query", "=> location.pathname + (query", "test/refused-forms.test.ts"],
  ["a save as Public pulls up what is under the recipients", "src/ui/share-settings.ts", "if (answer.visibility === \"public\") E.list", "if (false) E.list", "test/refused-forms.test.ts"],
  ["the reason for a wrong address can be over the top of the screen", "src/ui/share-settings.ts", "  if (message) f.err.scrollIntoView({ block: \"nearest\" });\n", "", "test/refused-forms.test.ts"],
  ["an address that Save takes along pushes the button away from the finger", "src/ui/share-settings.ts", "  scrollBy(0, place.getBoundingClientRect().top - top);\n", "", "test/refused-forms.test.ts"],
  ["a wrong tag leaves the button where the address taken along pushed it", "src/ui/share-settings.ts", "  // The list may have a row more now, or the page may have gone to a reason: the button comes back under the finger.\n", "  if (wrong) return wrong.input.focus();\n", "test/refused-forms.test.ts"],
  ["the button's place is measured by a text that can be gone after the press", "src/ui/share-settings.ts", "const place = status.parentElement!, { top }", "const place = status, { top }", "test/refused-forms.test.ts"],
  ["the button comes back and what is wrong stays off the screen", "src/ui/share-settings.ts", "(wrong?.err ?? place)", "place", "test/refused-forms.test.ts"],
  ["the answer to a save can be over the top of a low screen", "src/ui/share-settings.ts", "(wrong?.err ?? place).scrollIntoView(", "wrong?.err.scrollIntoView(", "test/refused-forms.test.ts"],
  ["a save takes the focus from its button", "src/ui/share-settings.ts", "  if (document.activeElement === document.body) at.focus({ preventScroll: true });\n", "", "test/refused-forms.test.ts"],
  ["a save takes the focus from where the person has gone meanwhile", "src/ui/share-settings.ts", "if (document.activeElement === document.body) at.focus(", "at.focus(", "test/settings-page.test.ts"],
  ["an address that is in the list already stops a save", "src/ui/share-settings.ts", "  return res.remainingDraft === \"\";\n", "  return res.error === null;\n", "test/refused-forms.test.ts"],
  ["a late change of the tags alone is not known as one", "src/ui/share-settings.ts", "expectedRevision: base.revision }", "expectedRevision: changes().visibility || changes().emails ? base.revision : undefined }", "test/settings-page.test.ts"],
  ["a change of the tags alone need not name the settings it was made to", "src/share-settings.ts", "if (typeof expectedRevision !== \"string\") return fail(", "if (typeof expectedRevision !== \"string\" && !fields.tags) return fail(", "test/settings-page.test.ts"],
  ["a save sent twice is told of a conflict", "src/store.ts", "saved.length || there ?", "saved.length ?", "test/settings-page.test.ts"],
  ["a save as Public sent twice is told of a conflict", "src/store.ts", "emails: visibility === \"public\" ? [] : emails, tags });", "emails, tags });", "test/settings-page.test.ts"],
  ["a late save is said to be saved when only what it names holds", "src/store.ts", "JSON.stringify({ visibility, emails: visibility === \"public\" ? [] : emails, tags });", "JSON.stringify({ ...found.settings, ...settings });", "test/settings-page.test.ts"],
  ["a save with nothing changed is said to be saved without asking", "src/ui/share-settings.ts", "  saved = false;\n  busy = true;\n", "  saved = !Object.values(changes()).some(Boolean);\n  if (saved) return sync();\n  busy = true;\n", "test/settings-page.test.ts"],
  ["a save with nothing changed is noted as a change", "src/store.ts", "return set.length ? sql`UPDATE", "return true ? sql`UPDATE", "test/settings-page.test.ts"],
  ["a new Version counts as a change of the settings", "src/store.ts", "raw(\"public || COALESCE(read_scope", "raw(\"changed_at || public || COALESCE(read_scope", "test/settings-page.test.ts"],
  ["another session's change of the recipients is not seen", "src/store.ts", " || recipient_emails || tags\")", " || tags\")", "test/past-bugs.test.ts"],
  ["the page's script cannot change the largest settings", "src/share-settings.ts", "readBody(req, true, undefined, MAX_BYTES)", "readBody(req, true)", "test/settings-page.test.ts"],
  ["the settings of a Share that is gone stay on the screen", "src/ui/share-settings.ts", " || res.status === 404)", ")", "test/settings-page.test.ts"],
  ["the answer to a save stands under its button, and showing it moves the button", "src/ui/settings.css", "flex-wrap: wrap-reverse;", "flex-wrap: wrap;", "test/refused-forms.test.ts"],
  ["a refused token form opens limits that nobody chose", "src/pages.ts", "class=\"token-scope\"${limited &&", "class=\"token-scope\"${typed &&", "test/refused-forms.test.ts"],
  ["why nothing was erased is off the screen", "src/pages.ts", "}#erase\" class=\"create\"", "}\" class=\"create\"", "test/refused-forms.test.ts"],
  ["a refused erase form comes back empty", "src/index.ts", "say(status, { error, typed })", "say(status, { error, typed: \"\" })", "test/refused-forms.test.ts"],
  ["a refusal needs one line more than the text whose place it takes, in wide letters", "src/pages.ts", "Check the role, the Share pin (12 characters), the expiry (such as 7d) and the max Share days.", "Invalid token scope or expiry: choose a valid role, 12-character Share slug when pinned, expiry duration, or max Share days.", "test/language.test.ts"],
  ["a refused token form comes back asking for full power", "src/index.ts", "refuse(400, wanted, typed)", "refuse(400, wanted)", "test/token-scopes.test.ts"],
  ["an answer replaces the button that is being pressed, and the press is lost", "src/ui/board.ts", "for (let waits = 60;", "for (let waits = 0;", "test/boards.test.ts"],
  ["an answer waits for ever for a press whose end nothing tells", "src/ui/board.ts", "for (let waits = 60;", "for (let waits = Infinity;", "test/boards.test.ts"],
  ["of two buttons pressed before an answer, one is lost", "src/ui/board.ts", "if (button) pressed.push([button, value]);", "if (button) pressed = [[button, value]];", "test/boards.test.ts"],
  ["grouping takes back the page on its way", "src/ui/board.ts", "!typing) ask(\"page\", pageOf());", "!typing) ask();", "test/boards.test.ts"],
  ["one column's own width gives every column its own", "src/ui/board.ts", "if ([...widths.values()].every(({ own, now }) => own === now)) widths.clear();", "if (to === undefined) widths.clear();", "test/boards.test.ts"],
  ["a refused save is shown as saved", "src/ui/share-settings.ts", "  if (res?.ok && answer) {", "  if (answer) {", "test/settings-page.test.ts"],
  ["a refused settings form is sent again as if it had seen the last change", "src/pages.ts", "${typed ? typed.get(\"revision\") : revision}", "${revision}", "test/settings-page.test.ts"],
  ["after a refused save the page is still sure of what is stored", "src/ui/share-settings.ts", "  base = { revision: base.revision };\n", "", "test/settings-page.test.ts"],
  ["a conflict loses what was typed", "src/share-settings.ts", "{ note: answer.status, typed,", "{ note: answer.status,", "test/settings-page.test.ts"],
  ["a tag on offer is read as two", "src/ui/email-tag.ts", "/[,;\\r\\n]|^\\s|\\s$/.test(value) ? JSON.stringify({ [key]: value }) : value", "value", "test/settings-page.test.ts"],
  ["a stale sign-in loses the limits a token was asked with", "src/index.ts", "refuse(403, \"stale-sign-in\", typed);", "refuse(403, \"stale-sign-in\");", "test/token-scopes.test.ts"],
  ["of two tags picked before an answer, one is lost", "src/ui/board.ts", "return ask(name, value);", "return ask();", "test/boards.test.ts"],
  ["the settings form saves for another site", "src/share-settings.ts", "if (posted ? !sameOrigin(req, url) :", "if (posted ? false :", "test/settings-page.test.ts"],
  ["a settings form is read whatever its content type is", "src/share-settings.ts", "!== \"application/x-www-form-urlencoded\") return { wants: 400 };", "=== \"none\") return { wants: 400 };", "test/settings-page.test.ts"],
];

const USAGE = "Usage: node scripts/mutate.mjs [--check] [--only <text>] [--shard <index>/<total>] [--jobs <n>]";

/** Every argument is one of these, or nothing is read, copied or run. */
function options(args) {
  try {
    const string = { type: "string", multiple: true };
    const { check, ...given } = parseArgs({ args, options: { check: { type: "boolean" }, only: string, shard: string, jobs: string } }).values;
    const twice = Object.keys(given).find((name) => given[name].length > 1);
    if (twice) throw new Error(`--${twice} is given twice.`);
    return { check, only: given.only?.[0], shard: given.shard?.[0], jobs: given.jobs?.[0] };
  } catch (e) {
    console.error(`${e.message}\n${USAGE}`);
    process.exit(2);
  }
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

function parseShard(raw) {
  if (raw === undefined) return null;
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

// Seconds one mutation of a test file takes on CI, for balancing shards and starting the long ones first. Unlisted
// files take about 2.
const TEST_FILE_SECONDS = {
  "test/workerd.test.ts": 44,
  "test/cli.test.ts": 15,
  "test/browser.test.ts": 25,
  "test/setup-ownership.test.ts": 18,
  "test/mutation-gate.test.ts": 17,
  "test/site.test.ts": 16,
  "test/boards.test.ts": 13,
  "test/cli-site.test.ts": 12,
  "test/settings-page.test.ts": 11,
  "test/cli-answers.test.ts": 8,
  "test/home.test.ts": 7,
  "test/past-bugs.test.ts": 5,
  "test/limits.test.ts": 4,
  "test/cli-token.test.ts": 4,
};

const cost = (m) => TEST_FILE_SECONDS[m[4]] ?? 2;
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

const BUNDLE = "src/ui/generated-assets.ts";

async function runMutation(copy, [, file, from, to, testFile]) {
  const broken = (reason) => ({ state: "BROKEN", reason, failed: [] });
  const path = join(copy, file);
  const directory = mkdtempSync(join(tmpdir(), "htmlgate-mutation-"));
  let original;
  let built;
  try {
    original = readFileSync(path, "utf8");
    const count = anchors(original, from);
    if (count !== 1) return broken(`anchor found ${count} times in ${file}`);
    const reportFile = join(directory, "result.json");
    const teardownFile = join(directory, "teardown.txt");
    writeFileSync(path, original.replace(from, () => to));
    if (file.startsWith("src/ui/")) {
      // The browser gets the bundle, not this file.
      built = readFileSync(join(copy, BUNDLE));
      const build = await execute(process.execPath, ["scripts/build-ui.mjs"], copy, process.env);
      if (build.status !== 0) return broken(`the mutated page script does not build: ${build.stderr.trim().slice(0, 1000)}`);
    }
    if (file.startsWith("packages/cli/")) {
      // The mutant has only to type-check: removing code often leaves an import or a local unused.
      const types = await execute("node_modules/.bin/tsc", ["-p", "packages/cli", "--noUnusedLocals", "false"], copy, process.env);
      if (types.status !== 0) return broken(`the mutated CLI does not type-check: ${(types.stdout + types.stderr).trim().slice(0, 1000)}`);
    }
    // The reporter stops the run at its first failure, before the tests remove what they made.
    const run = await execute("node_modules/.bin/vitest", ["run", testFile, "--reporter", "./scripts/mutation-reporter.mjs"], copy,
      { ...process.env, TMPDIR: directory, HTMLGATE_MUTATION_REPORT: reportFile, HTMLGATE_MUTATION_TEARDOWN: teardownFile });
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
    if (built) writeFileSync(join(copy, BUNDLE), built);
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
  // A test that fails already would catch anything. On CI another job runs them all as they are.
  if (!process.env.CI) {
    const control = await execute("node_modules/.bin/vitest", ["run", ...new Set(chosen.map((m) => m[4]))], copies[0], process.env);
    if (control.status !== 0 && !interrupt.signal.aborted) throw new Error(`These tests fail before anything is planted, so they would catch nothing:\n${control.stdout}${control.stderr}`);
  }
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
