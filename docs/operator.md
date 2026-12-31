# Running an Instance

For the Operator, who runs an Instance in their own Cloudflare account and is also its only Author. [README](../README.md#set-up) has the first run.

`pnpm run setup` creates what it needs, all named after the Instance: the Worker, the D1 database `<name>-db`, the R2 bucket `<name>-bodies`, and Access applications for the pages, for `/robots.txt` (open to all, because link previews need it) and for guests. Running it again applies a changed setting or a new release. It deploys only committed source, checks everything it can before it writes, prints each step, and refuses a resource it cannot prove belongs to this Instance. Run it from one checkout at a time.

## Settings

`instance.json` is git-ignored, because it holds email addresses. For more than one Instance, give each its own file and pass it to every command: `pnpm run setup --config .instance/staging.json`.

| Setting | Meaning |
|---|---|
| `name` | 1 to 53 lowercase letters, digits or `-` |
| `authorEmail` | You: always on the Allowlist, and the only one who sees the board and the tokens |
| `allowlist` | Everyone else who may open **every** Gated Share whose link they have, one address each |
| `domain` | A hostname in a zone on this account. Without one the Instance is at `https://<name>.<subdomain>.workers.dev`. Taking it out later does not detach it: remove the Custom Domain in the dashboard |
| `language` | `"en"` (default) or `"pt-BR"`, for the Instance's own pages |
| `expiryDays` | How long a Share lives after its latest publish: 30 by default, 0 for ever. A Share picks up a change at its next publish |
| `maxExpiryDays` | The longest expiry anyone can set. A Share with a longer one is cut to it at its next change |
| `defaultVisibility` | `"gated"` (default) or `"private"`, for new Shares |
| `storageLimitGB` | Publishing stops at this much stored data, 5 by default. It does not limit reads |
| `mfa` | `true` asks for a second factor once a day. First allow a method in Zero Trust (Access controls, Access settings) and enrol yours at `https://<team>.cloudflareaccess.com/AddMfaDevice`. To turn it off, set `false`, run setup, then turn it off on the application in Zero Trust |
| `guestAccess` | `true` lets people outside the Allowlist open Restricted Shares: see [Guests](#guests) |
| `contentDomain` | A second hostname that serves only Share HTML and files, so the sign-in cookie never goes with them. Needs `domain` |
| `d1Location`, `r2Location` | Where the first setup creates the storage: `wnam`, `enam`, `weur`, `eeur`, `apac` or `oc`. The distance from your readers to it decides how fast a Share opens; moving the Worker next to it does not help |
| `r2Jurisdiction` | `"eu"` or `"fedramp"` |
| `rateLimitNamespaceBase` | Workers on one account share rate-limit counters by number. Each Instance uses two, 1001 and 1002 by default; give a second Instance its own |
| `staging` | `true` for a pre-production Instance: no hourly cleanup. Give it its own name and hostname, and only made-up content |
| `bootstrapStorage` | The identity of a database or bucket you created yourself for a new Instance: `{"accountId", "databaseId", "bucket": {"createdAt", "jurisdiction"}}`, as `cf r2 buckets list` prints them (`"default"` when it prints no jurisdiction) |

On a Custom Domain, also turn on **Always Use HTTPS** (SSL/TLS, Edge Certificates), and leave the zone's **Normalize incoming URLs** on (Rules, Settings).

## Guests

With `guestAccess`, anyone can sign in at `/s/*`, and the Worker opens a Restricted Share only to the addresses listed on it. So every identity provider you allow must verify the addresses it reports: one that does not would let anyone in as anyone.

1. Set up the Instance without `guestAccess`.
2. In Zero Trust, on the application `htmlgate: <name>`, choose the identity providers explicitly, and keep a single Allow policy with exactly the Allowlist's addresses.
3. Set `"guestAccess": true` and run setup. It checks both applications and says what does not fit.
4. Try it on a staging Instance first: a member, an invited guest, someone not invited, and a guest you remove while their page is open.

From then on you change that policy yourself whenever the Allowlist changes, before running setup. Guests cost Worker requests and D1 reads even when a Share refuses them. To stop, delete the application `htmlgate: <name> guests` in Zero Trust, take the setting out, run setup, then `pnpm run token revoke-all`.

## Day to day

| To | Do |
|---|---|
| Add or remove a person | Change `allowlist` and run setup. A removed person is out on their next request, open pages included. With guests on, change the policy first and take them off each Restricted Share |
| Create or revoke a token | `/tokens`, or `pnpm run token create <name>`, `list` and `revoke <id>` |
| End every open ticket | `pnpm run setup --rotate-ticket-key` |
| End every token, ticket and sign-in | `pnpm run token revoke-all`. Your other Access applications sign you out too. Lost a device? See [To stop someone](#when-something-breaks) |
| Update | Read the [CHANGELOG](../CHANGELOG.md), `git pull`, `pnpm install`, `pnpm run setup`, and update the CLI. If there is a migration, the Instance can answer with errors for about a minute |
| Check what is stored | `pnpm run storage:inventory` |

Going back to a release before 0.6.0 is not supported: tokens with limits stop working and folder sites cannot be read. Before 0.4.0 it is unsafe: everyone on the Allowlist could open Private and Restricted Shares.

## Costs and abuse

A token can make 60 changes a minute per Cloudflare location, and repeated views count once a minute. Reads have no limit: anyone with a public link can make requests that cost a Worker request, a D1 query and an R2 read, and a limit inside the Worker would not stop the billing. So:

- Add a usage-based billing notification for the account.
- On a Custom Domain, add a rate limiting rule (Security, WAF) for `/p/*`, `/f/*`, `/c/*` and `/api/*`, on `contentDomain` too. Every file of a site is a request, so allow what one reader needs: htmlgate.com uses 100 per 10 seconds per address. A workers.dev hostname has no WAF.

## When something breaks

The Worker logs only errors, to Workers Logs, and each line says what failed and what happens next. Nothing sends an alert. An external monitor can watch `/api/onboard` (200; 503 when the settings are lost) and `/p/aaaaaaaaaaaa` (404; 500 when the database is down).

**To stop someone**, act from a device you trust. If the attacker has your email or identity provider, secure that first, or they simply sign in again. Secure your Cloudflare account too, which nothing below protects: in your profile, revoke the device's session and the OAuth authorizations of Wrangler and cf, and delete every API token it held.

- Your lost device, or everything at once: `pnpm run token revoke-all`. Run it until every step is done. After a `wrangler rollback`, the ticket key cannot change until `pnpm run setup` deploys again; an open ticket lasts an hour at most. Do not deploy while it runs.
- Someone else's lost device: first `pnpm exec cf zero-trust access users revoke --email <email> --force` with their email, then `revoke-all`, which ends only your own session with the Cloudflare team. Theirs would let that browser in again without asking who it is. They are signed out of your other Access applications too.
- Then `pnpm exec cf zero-trust access logs access-requests list` shows the latest sign-ins, and `pnpm run token list` each token's last use.
- One token: `pnpm run token revoke <id>`. One person: see the table above.
- Someone hammering a public link: `htmlgate gate <slug>`, or block their address with a WAF rule.

## Recovery

Keep the originals of what you publish: recovering means publishing them again. There is no backup that covers D1 and R2 together. D1 Time Travel restores the rows of the last 7 days (30 on Workers Paid) and leaves R2 as it is. Nobody has rehearsed this on a real Instance.

1. **Close the Instance.** Block every hostname with a WAF rule (turn workers.dev off if that is where it answers), stop your publishers, and remove the Cron Trigger in the dashboard. Cloudflare can take 15 minutes to stop the schedule, and a run can last another 15.
2. **Save the present state**, privately: `pnpm run storage:inventory --json`, the revoked token ids, the erased Shares, and `SELECT slug, public, read_scope, recipient_emails, deleted_at, expires_at, latest_version FROM shares`.
3. **Restore.** `pnpm exec wrangler d1 time-travel info <name>-db` prints the bookmark of this moment; keep it, it undoes the restore. Then `pnpm exec wrangler d1 time-travel restore <name>-db --timestamp=<a time before the damage, as 2026-12-30T09:00:00Z>`. Both need `--config .instance/<name>.wrangler.jsonc`.
4. **Compare.** Run the inventory again. It prints which table names each key missing from R2: publish again what `versions` or `blobs` wants, and ignore what only `trash` does. Do not let the cleanup run while a key is in `trash` and in another table.
5. **Do again what the restore undid**: revoked tokens (or `revoke-all`), erased Shares, and each Share's visibility, recipients, expiry and deletion.
6. **Reopen.** Check a Gated, a Public and an erased Share, run setup to put the schedule back, then lift the block.

## Remove an Instance

Delete the Worker first, so nothing answers, and check that its Custom Domain went with it. Then its Access applications, the bucket (it must be empty) and the database, which deletes every Share. Match each application's destination before you delete its id.

```sh
pnpm exec wrangler delete --name <name>
pnpm exec cf zero-trust access applications list --per-page 1000
pnpm exec cf zero-trust access applications delete <id> --force   # the pages, robots and guests
pnpm exec wrangler r2 bucket delete <name>-bodies
pnpm exec wrangler d1 delete <name>-db
```

## Decisions

- **R2 is required.** Bodies in D1 would be faster, but 500 MB per database on Workers Free is too small, a row holds 2 MB, and deleted bodies would stay restorable for 30 days. KV serves stale reads for up to a minute and allows 1,000 free writes a day. Cloudflare Artifacts costs about 30 times more to store.
- **No D1 read replicas:** a Share you just gated could stay public on one that lags.
- **No Deploy to Cloudflare button:** it cannot create the Access application.
- **Workers Free is untested.** Large sites need Workers Paid: the Worker checks every byte of a zip.
- **No undo for a deleted Share, and no audit log.**
