# Running an Instance

This guide is for the Operator: the person who sets up an Instance in a Cloudflare account they control. In 0.1, the Operator is also the only Author.

## What setup changes on your account

`pnpm run setup` reads `instance.json` and creates or updates four things, all named after your Instance:

| Resource | Name | Notes |
|---|---|---|
| D1 database | `<name>-db` | Holds Shares, Versions' metadata and tokens. Migrations are applied on every run. |
| R2 bucket | `<name>-bodies` | Holds each Version's body, one private object per Version: a page's HTML or a site's zip. It needs the account's R2 subscription. |
| Worker | `<name>` | Reachable at `domain` if you set one, and only there: its workers.dev hostname is off. Without a `domain`, reachable at `https://<name>.<subdomain>.workers.dev`. Preview URLs are off. Workers Logs keep only the Worker's unexpected errors: per-request invocation logs and traces are off (see [privacy.md](privacy.md)). It holds one secret, `TICKET_KEY`, and runs an hourly Cron Trigger that purges expired Shares unless `staging` is true. |
| Access application | `htmlgate: <name>` | Gates the Worker on every hostname it answers at, and its Version URLs. Leaves `/api/*`, `/p/*`, `/f/*` (and `/c/*` when `contentDomain` is set) to the Worker, so a Public Share's link preview and its image (`/p/<slug>/card.jpg`) load without a session. Setup preserves existing IdPs, custom policies, `session_duration`, and active MFA on reruns. |
| Access policy | `htmlgate: <name> allowlist` | Allows the emails in `instance.json`, one by one. |
| Access application (robots) | `htmlgate: <name> robots` | Opens `/robots.txt` to everyone with a `bypass` policy. A crawler reads a robots policy before anything else, and X refuses to build a link card for a site whose `robots.txt` it cannot fetch. Setup creates it, and refuses to repoint an application of that name at another host. |

It never changes other Workers, other Access applications, your login methods or your Zero Trust settings. It refuses a `domain` that another Worker or a DNS record already uses (see below). It refuses to continue if a Worker with your Instance's name already exists and is not an Instance.

Before any remote write, an existing Worker's ownership must be unambiguous: the same-name Access application must point only to that Worker, and every traffic-serving version must bind `DB` to this Instance's database UUID and `BODIES` to its bucket. Matching a database name alone is insufficient. Setup reads every Worker and Access application page and refuses missing, malformed or conflicting evidence. Existing Instances without a marker remain valid through their Access association and bindings. If no Access application exists, only an interrupted closed bootstrap with the matching `HTMLGATE_INSTANCE` marker and no gate settings can resume; a marker never overrides a mismatched Access destination.

## instance.json

```json
{ "name": "htmlgate", "authorEmail": "you@example.com", "allowlist": ["colleague@example.com"], "domain": "html.example.com", "language": "en", "expiryDays": 30 }
```

- `name` is 1 to 53 lowercase letters, digits or `-`. It sets the hostname.
- `authorEmail` is you. You are always on the Allowlist, and only you see the token page.
- `allowlist` names everyone else who may open Gated Shares. Each person can open every Gated Share whose link they have, so add only people you trust with all of them. An empty list admits only you. There is no "everyone at a domain" rule.
- `domain` is optional: a hostname in a zone on the same Cloudflare account. Setup attaches it to the Worker as a Custom Domain, which creates its DNS record and certificate. The Access application gates the Worker itself, so it covers this hostname too. Before it writes anything, setup refuses the domain unless an active zone on the account covers it, no other Worker serves it, and every DNS record with that exact name is this Worker's own. Wrangler runs without prompts here and would otherwise replace such a record or move the domain without asking. A wildcard record such as `*.example.com` does not block it: the Custom Domain takes over that one hostname, including from a Worker Route that reached it only through the wildcard. Setup cannot see Worker Routes. Taking `domain` out later does not detach it: remove the Custom Domain under the Worker's Settings, Domains & Routes in the dashboard.
- `language` is optional: `"en"` (the default) or `"pt-BR"`. It sets the language of the Instance's own pages (home, tokens, the Share viewer, not-found) for everyone who opens them. The API, the CLI, Cloudflare's sign-in page and the JSON errors an Instance answers with when it is misconfigured or fails stay in English. Any other value makes the Instance refuse everything, like any other malformed setting. Run setup again to change it.

- `expiryDays` is optional: how many days a Share lives after its latest publish, unless a Publisher sets a date. 30 when left out (or `min(30, maxExpiryDays)` when `maxExpiryDays` is set); 0 means Shares never expire on their own. A whole number up to 3650. Changing it applies to each Share from its next publish.
- `maxExpiryDays` is optional: a whole number from `1` to `3650`. Sets an Instance-wide expiry ceiling that caps every new or updated Share and refuses `never`. When set, an explicit `expiryDays` must be from `1` to `maxExpiryDays` (`0` is refused). A `PUT` or `PATCH` to `/api/shares/:slug` without `expires_at` shortens any existing expiry beyond the ceiling (or `never`) to `maxExpiryDays`. Leaving `MAX_EXPIRY_DAYS` blank in the Worker environment fails closed.
- `defaultVisibility` is optional: `"gated"` (the default, Instance Allowlist) or `"private"` (Author-only). Sets the initial visibility of newly created Shares without affecting existing Shares. Setting `DEFAULT_VISIBILITY` to a blank or unknown value in the Worker environment fails closed.
- `d1Location` / `r2Location` are optional creation-time Cloudflare location hints (`wnam`, `enam`, `weur`, `eeur`, `apac`, `oc`; `"sam"` is refused explicitly because D1/R2 do not offer South America — omit or use `"enam"`).
- `r2Jurisdiction` is optional (`"eu"` or `"fedramp"`), verified against the bucket identity on reruns and `token revoke-all`.
- `bodyCache` is optional (`false` by default). When `true`, binds the `BodyCache` `WorkerEntrypoint` (`env.BODY_CACHE_ENABLED = "1"`) to cache immutable R2 bodies behind `Cache-Tag: share-<slug>` after D1 auth passes, purging tags on writes, erasure, and scheduled expiry.
- `contentDomain` is optional (requires `domain`, must differ from `domain`): cookie-free hostname serving `/p/*`, `/f/*`, and `/c/<ticket>/raw` inside opaque-sandboxed Viewer iframes so Access cookies never leak onto raw Shares.
- `rateLimitNamespaceBase` is optional: a whole number from `1000` to `999999998` (defaults to `1001` when omitted). Setup assigns `WRITE_LIMIT` to `<base>` and `VIEW_LIMIT` to `<base + 1>`. Cloudflare shares rate-limit namespace IDs across Workers in the same account, so co-hosted apps or multiple Instances on one account should pick distinct non-overlapping ranges.

- `mfa` is optional, `false` when left out. With `true`, signing in to the Instance also asks for a second factor, once a day: one of the methods your Zero Trust organization allows for web sign-in (an authenticator app, biometrics such as Touch ID, or a security key). Setup refuses it while the organization allows none. Before turning it on: in the dashboard, Zero Trust, Access controls, Access settings, under Allow multi-factor authentication choose the methods and save; enrol yours at `https://<team>.cloudflareaccess.com/AddMfaDevice`; then set `"mfa": true` and run setup. Setting `false` does not turn MFA off on an application that has it: setup leaves the application's MFA setting as it is, and prints a note when Cloudflare reports it still on. To turn it off, set `false`, run setup, then disable MFA on the application in Zero Trust. Turning it on belongs here, not in the dashboard. Tokens, the CLI and Public Shares never pass Access, so they are unaffected.
- `staging` is optional and defaults to `false`. Set it to `true` in a separate pre-production Instance's file to keep its Cron Trigger list empty from the first deploy. Use a distinct name and hostname, verify the D1 and R2 bindings are separate, and publish synthetic fixtures only. After release acceptance, disable staging ingress and check its schedule and writes before applying the teardown procedure.

The file is git-ignored. Keep it out of commits: it holds email addresses.

### Reusing pre-created storage

For a new Instance, setup refuses to adopt a same-name database or bucket on the strength of its name. If you created either intentionally, verify its identity in the same Cloudflare account and add `bootstrapStorage` to the private Instance file. Include `accountId` and the fields for the resources you intend to reuse. `databaseId` is the D1 UUID. The `bucket` fields are its `creation_date` as `createdAt` and its `jurisdiction` as returned by `cf r2 buckets list`. Setup supports a private bucket in the default jurisdiction. An omitted jurisdiction in the provider listing means `default`.

```json
{
  "bootstrapStorage": {
    "accountId": "<account-id>",
    "databaseId": "<database-uuid>",
    "bucket": { "createdAt": "<creation-date>", "jurisdiction": "default" }
  }
}
```

Keep `.instance/<name>.bootstrap.json` private. Setup records the identities it receives from Cloudflare as it creates resources, so an interrupted run can resume. If a create succeeded without a saved receipt, identify the new resource independently and use `bootstrapStorage` to pin it before retrying. Run setup from one checkout at a time for an Instance. After setup completes, the deployed Worker and its Access application provide additional ownership evidence on reruns.

On first setup, `cf` needs permission to create missing D1 and R2 resources. Wrangler still applies migrations and deploys the Worker. Use the same Cloudflare account for both tools.

## The order setup follows

On the first run:

0. It requires Git's top-level directory to be this project's directory, comparing canonical paths, then stops if `src`, `site`, `migrations`, `packages/cli/src`, `scripts`, `package.json`, `pnpm-lock.yaml` or `tsconfig.json` hold uncommitted changes: a deploy ships the working tree, so commit or restore them first. Use a Git clone or registered worktree; a downloaded copy inside another checkout is refused. Symlink aliases of the checkout work. The landing's `site:deploy` uses the same guard.
1. It checks that Wrangler and `cf` act on one and the same account, and stops before writing anything if not. Wrangler deploys the Worker and `cf` sets up its Access application, so on two accounts the Worker would have no gate of its own. With several accounts on Wrangler's login, set `CLOUDFLARE_ACCOUNT_ID`. A `cf` login must reach only that one account; use a profile or token scoped to it (`cf auth create`, `cf auth activate`).
2. If you set `domain`, it checks that the domain is free or already this Instance's, and stops before writing anything if not.
3. It verifies ownership of existing resources and discovers storage before creating anything. Bucket discovery follows ascending names until an empty page. A malformed or non-advancing list, or a listing that still returns buckets after 1,000 pages, stops setup before writes. A reused bucket must explicitly have its managed public domain and every custom domain disabled. Setup creates any missing bootstrap resources, saves their identities, then applies migrations.
4. It deploys the Worker with workers.dev off, no custom domain and only its Instance marker. Without gate settings it still refuses every gated request.
5. It creates the Worker's `TICKET_KEY` secret: 32 random bytes, handed to Wrangler on stdin, never printed or written to disk. Later runs keep it.
6. It creates the Access application for that Worker.
7. It deploys again, reachable now, with the settings: the Access team URL, the application's audience tag, your email, the Allowlist, `expiryDays` and (when set) `maxExpiryDays` and `defaultVisibility`. With a `domain`, the Worker answers there and its workers.dev hostname stays off; without one, workers.dev is turned on.
8. On that hostname, it checks that `/` sends a signed-out visitor to this Instance's own Access application, that `/api/shares` asks for a token, and that `/f/` reaches the Worker rather than Access.

### Guest sign-in for individual Shares

**Rollback boundary.** Once an Author can save Private or Restricted Shares, keep every serving Worker on a version that enforces migration `0012` or later. Once `v0.6.0` migrations (`0013`–`0015`) are applied, keep all serving Workers on **`v0.6.0+`** — pre-0.6 Workers ignore `role`, `expires_at`, `share_slug`, `max_expiry_days`, and `allow_public_write` on legacy digest queries and do not know how to garbage-collect `site_cas`, `blobs`, or `blob_grants`. As a fail-closed defense in depth, `v0.6.0` stores ordinary scoped, expiring, `max_expiry_days`-bounded, or `allow_public_write = 0` tokens under `"scoped:"`-prefixed digests so any accidental pre-0.6 code rejects them with `401`. Rolling back below `v0.6.0` is unsupported while scoped or CAS state exists: contain ingress, restore D1 via Time Travel to a pre-`0013` bookmark, revoke existing sessions/tokens/tickets, and reconcile R2 ([Recovery](#recovery)). A pre-0.6 Worker never cleans up or serves CAS artifacts; roll forward with `v0.6.0+` instead of downgrading below `0012`/`0013`.

Set `"guestAccess": true` on an Instance with a Custom Domain to provision a second sign-in application for `/s/*`. Cloudflare Access authenticates anyone who can sign in through an enabled identity provider. The Worker reads the verified email and decides whether the reader can open that Share. Management still uses the Worker-wide Access application and Instance Allowlist. Setup checks that the two paths redirect to different audiences.

An authenticated guest can incur Worker requests and D1 reads even when the Share refuses access. When enabling guest sign-in, monitor request volume and D1 reads against the Instance's allowance.

First set up the Instance without guest sign-in. On its management application, select an explicit list of identity providers that can authenticate both existing members and intended guests. Use one Allow policy whose email rules exactly match the Instance Allowlist. Setup rejects extra policies, Require or Exclude rules, approval, purpose justification, isolation, policy-level MFA and differing policy session durations. WARP authentication, automatic cloudflared authentication, SCIM and explicitly disabled application MFA are unsupported for guest activation.

Setup reads the existing management application and uses its provider list, session duration and custom browser MFA settings for a new guest application. If management inherits organization MFA, guests inherit the same organization setting. For custom MFA, enable its authenticators at the organization level and arrange guest enrollment. Setup checks an existing guest application against these requirements before proceeding. Manage existing Access applications in Zero Trust while guest sign-in is enabled, including updating the management policy when the Instance Allowlist changes. Setup checks configuration at execution time. Coordinate later changes to either application, the organization and identity providers, and revoke old sessions when changing authentication requirements.

Before enabling production, use a separate Instance with `"staging": true`, isolated storage, a custom staging domain and synthetic accounts. Reproduce the production IdP, MFA and policy settings. In fresh browser sessions, verify the expected IdP and effective MFA challenge for members and guests. Verify legacy links for members, an invited guest opening a Restricted Share, denial for an uninvited account, and denial after invitation removal even with an existing ticket. Check that the Author can still switch between a Share and management, guests cannot open management, and Public Shares and ticketed assets load. The two Access redirects must show distinct audiences. Between creation of the path application and deployment of the matching Worker, gated reads can be temporarily unavailable.

To disable guest sign-in, verify the name and exact path of the guest Access application, remove it in Zero Trust, remove `guestAccess` from the Instance file, and rerun setup. The Worker-wide policy resumes on the Share path once the path application is removed. Run `token revoke-all` after setup to end any still-live tickets.

If the account has no R2 subscription, setup stops at the bucket and says where to add it.

On later runs it updates the policy and deploys in place. A run that applies a new migration is the exception: setup migrates the database first and deploys last, so for about a minute the Instance can answer with errors. If setup stops in between, run it again: a migration is applied once, and the deploy then completes.

Access can take a few seconds to apply. If the last check fails, run setup again. Meanwhile the Worker refuses every gated request on its own: it trusts only a signed Access token whose audience matches.

## Several Instances from one checkout

Setup writes the Worker's config to `.instance/<name>.wrangler.jsonc`, one file per Instance. Give the Instance its own instance file and pass it everywhere:

```sh
pnpm run setup --config .instance/production.json
pnpm run token list --config .instance/production.json
```

The token command refuses an Instance whose config does not exist yet: run setup for it first.

## Publish a site from Cloudflare Artifacts

Use [Artifacts as a Git remote](https://developers.cloudflare.com/artifacts/api/git-protocol/). In your CI system, trigger a job after a push to the trusted release branch. Check out the exact pushed commit with read access, build in a clean workspace and pass only the resulting static directory and commit ID to a separate publish step. No Artifacts binding is needed on the htmlgate Worker.

For example, with the CLI installed, inject `HTMLGATE_URL` and a scoped `HTMLGATE_TOKEN` from CI secrets **only into the publish step**. Set `SOURCE_COMMIT` from the trusted checkout's `git rev-parse HEAD`. Run outside the source checkout, with the generated site in `dist/`:

```sh
set -eu
: "${HTMLGATE_URL:?}" "${HTMLGATE_TOKEN:?}" "${SOURCE_COMMIT:?}"
test -f dist/index.html
htmlgate publish ./dist --key weekly-report --output json --title "Weekly report" \
  --provenance "{\"commit\":\"${SOURCE_COMMIT}\"}"
```

Use a publisher allowed to create Shares. Keep using the same publisher token for that key. A replacement publisher token cannot update a Share created by the old one. The first run creates a Share. Later runs with the same key update that live Share and preserve its audience. After expiry or deletion, the next publish can create a new URL. For a fixed existing Share, use `--slug <slug>` instead of `--key weekly-report` with a writer scoped to that Share.

Verify the returned JSON fields `url` and `latest_version`. After two directory publishes, run `htmlgate diff <slug> 1 2` to check changed paths. Both versions must use content-addressed storage. Serialize jobs per key and discard duplicate or outdated events before publishing. A repeated publish can add another version.

## Day to day

| Task | How |
|---|---|
| Add or remove a person | Edit `allowlist`, run `pnpm run setup`. A removed person loses Gated access on their next request after the update. |
| Change the pages' language | Set `language` to `"en"` or `"pt-BR"`, run `pnpm run setup`. |
| See what is published | Your home page at `/` lists your 50 most recently updated Shares, with each one's state, latest Version and last Publisher; `htmlgate list` lists them all. |
| Create a token | The token page at `/tokens`, or `pnpm run token create <name>`. It is shown once. |
| List or revoke tokens | The token page, `pnpm run token list` / `revoke <id>`, or any Publisher with `htmlgate tokens list` / `revoke <id>`. |
| Update to a new version | Read the CHANGELOG entry, then `git pull`, `pnpm install`, `pnpm run build:cli` (or `pnpm run cli:install` for a Homebrew install), `pnpm run setup`. Migrations keep your Shares. The CLI and the Instance change together: an older CLI may get not-found answers from a newer Instance. After every production deploy, run `pnpm run cli:install` on the owner's machine and report the linked rebuild receipt (`<version>_1`) and installed artifact verification separately from the CLI version string. |
| See how often your Shares are opened | `/metrics` on the Instance (Author only) lists your 500 most recently updated Shares with their views over the last 30 days and all time, and a button to open each; the home's board shows the 30-day count on each row. The Instance counts page navigations server-side, one row per Share and UTC day, with no cookie and no visitor identity, so a count says how often, never by whom. The landing's own page counts are a separate thing, in Workers Analytics Engine (`cf analytics_engine sql query`, README). |
| See what a leaked token did | `htmlgate list --public`, and `changed_by` on each Share. |
| Share a link that shows a preview | A **Public** Share's link (`/p/<slug>`, what `htmlgate public` and `htmlgate publish` print) unfurls as a large card: the Share's title, its description and the Instance's poster at `/p/<slug>/card.jpg`. A **Gated** Share's link (`/s/<slug>`) never previews, because it sits behind the gate; making the Share public is the switch. `/robots.txt` allows crawlers to read `/p/` and nothing else, which is what makes a card possible on X; the pages carry `noindex`, so readable is not listed. The description the Publisher wrote goes to the card; the page itself shows the title and the HTML, not the description. X caches a card per URL, so an already-posted link can keep its old (image-less) card until that cache expires; re-gating a Share does not clear that cache either. To make a crawler fetch it again, change a query parameter **other than `v`** (`?x=2`, not `?v=2`): `v` selects a Version, and an unknown Version answers not-found. |
| Change how long Shares live | Edit `expiryDays` (and optionally `maxExpiryDays` to enforce a ceiling), run `pnpm run setup`. A Share picks up the new default at its next publish, and `maxExpiryDays` clamps longer existing expiries on the next `PUT` or `PATCH`. |
| Change default visibility for new Shares | Set `defaultVisibility` to `"gated"` or `"private"`, run `pnpm run setup`. Applies to newly created Shares without changing existing ones. |
| End every open ticket | `pnpm run setup --rotate-ticket-key`. Viewers reload a Gated site's page to get a new one. |
| End every token, ticket and sign-in | `pnpm run token revoke-all`. See "Stop a caller" below. |

## Remove an Instance

Delete, in this order:

1. The Worker, so nothing answers at its hostname.
2. The Access applications `htmlgate: <name>`, `htmlgate: <name> robots`, and `htmlgate: <name> guests` if enabled.
3. The bucket and the database, which deletes every Share.

If you set `domain`, check under Workers & Pages, Domains that the Custom Domain went with the Worker.

Check the active Cloudflare account in both Wrangler and `cf`. Verify the Worker no longer serves the Instance before removing its Access applications. Match each application's destination to this Instance before deleting its ID.

```sh
pnpm exec wrangler delete --name <name>
pnpm exec cf zero-trust access applications list
pnpm exec cf zero-trust access applications delete <main-app-id> --force
pnpm exec cf zero-trust access applications delete <robots-app-id> --force
pnpm exec wrangler r2 bucket delete <name>-bodies   # it must be empty first
pnpm exec wrangler d1 delete <name>-db
```

`cf ... delete` without `--force` prints "Aborted." and still exits 0. Check that the resource is gone.

## HTTPS and the sign-in cookie

- The Instance never serves an API request or a change over plain http: it answers `403 https_required`, and sends a page visit to the same address on https. Every answer carries `Strict-Transport-Security: max-age=31536000`, without `includeSubDomains`, because your domain may have other hosts that are not https.
- On a Custom Domain, also turn on **Always Use HTTPS** for the zone (SSL/TLS, Edge Certificates). Cloudflare then redirects plain http before the Worker runs, so `/api/*` over http gets a 301 instead of the Worker's 403. Either way, nothing is served in clear. HSTS for the whole zone, and preloading, are your call: they bind every host on the domain.
- Setup sets the Access application's cookie to `SameSite=Lax` and `HttpOnly`. Another site cannot make a signed-in browser send it with a form or a background request, and no script can read it. Following a link to a Share from email or chat still works, because Lax cookies go with top-level navigation. After an update that changes these settings, sign in once on the Instance and open `/tokens` and a Gated Share to confirm.

## Costs and abuse

The Worker limits changes, 60 a minute per token, and view counts: a Share's page counts at most once a minute per network address, an IPv6 address by its /64 (Cloudflare's rate limiter, keyed on the network and the Share, which the Worker never stores), so repeating a request neither inflates a count nor costs a database write each time. Everything else is a Worker request, and a Public Share's body, or one file of a site, also costs one D1 query and one R2 read. Anyone with a public link can make those requests. A limit inside the Worker would not stop the Worker requests from being billed, so put the guard at Cloudflare:

- Add a usage-based billing notification for the account (Notifications), so a surge shows up before the invoice does.
- On a Custom Domain, add a rate limiting rule for `/p/*`, `/f/*` and `/api/*` (Security, WAF, Rate limiting rules). It runs before the Worker, and an Instance with a `domain` answers nowhere else, so no request goes around it. An Instance without a `domain` answers only on workers.dev, which has no WAF. On the Free plan the rule matches the path only, counts 10 s windows and blocks for 10 s. Every file of a site is a request on `/p/` or `/f/`, so set the threshold above what one viewer requests in 10 s: a page with all its files, then the next page. htmlgate.com uses 100 per 10 s per IP on all three. `pnpm run smoke` and `pnpm run bench --live` space their requests 600 ms apart, a page with its frame counting as two (`HTMLGATE_LIVE_GAP_MS` changes it), so they stay under 20 per 10 s.

## When something breaks

**What you can see.** An Instance logs errors only, to Workers Logs (the Worker, Observability), kept 3 days on Workers Free and 7 on Paid. Nothing in 0.1 sends an alert: look there, or add a notification of your own. The lines to search for:

- `unhandled`: a request failed with a 500.
- `scheduled expire` or `scheduled trash`: a step of the hourly cleanup failed. The other step still ran, and the next hour retries. Until it works again, expired Shares stay hidden but their bodies stay in the bucket and count toward the storage cap.
- `access`: the team's certs endpoint did not answer, or not with keys, so no sign-in could be verified. While it lasts, every gated page answers not-found, the Author's included. The line holds an error code and message, never the token. A token that fails its own checks is not logged, whoever sent it.
- `trash`, `erase cleanup` or `erase sweep`: deleting bodies from the bucket failed after a change, an erase, or a scheduled erase prefix sweep. The answer already went out; the hourly cleanup retries (a failing erase sweep backs off 5 minutes per slug).
- `missing body`: a Version's row points at a body the bucket does not have. The reader got a 404.
- `cache read` or `cache purge`: reading from or purging `share-<slug>` tags on `BodyCache` failed when `bodyCache` is enabled (`cache read` falls back directly to R2).
- `view count`: counting a view of a Share's page failed. The reader got the page anyway; the next view tries again.

**Uptime.** Point an external monitor at these, which need no sign-in:

- `https://<your Instance>/api/onboard` expecting 200. It answers 503 when the Instance has lost its settings. It reads no database.
- `https://<your Instance>/p/aaaaaaaaaaaa` expecting 404. It runs one database query, so a database outage shows as a 500.

**Stop a caller.**

For a lost or compromised device, act from a trusted device as the Operator of the affected Instance. Secure the affected email/identity-provider and Cloudflare accounts if compromised. Keep incident records privately outside Git: affected token ids, revocations, erased Share slugs, times and recovery decisions, never token values or ticket URLs. 0.1 has no durable security audit ledger or automatic incident revocation. Commands below select an Instance with `--config`; for the default `instance.json`, revoke a token with `pnpm run token revoke <id>`.

- Everything at once: `pnpm run token revoke-all --config .instance/production.json` (substitute your Instance's config file). It first checks that Wrangler and `cf` are logged in to the same single account, as setup does, and stops before any change if they are not. Then it revokes every Access sign-in to the Instance's application (so a stolen session cannot make a new token while the rest runs), records the time of the revocation and revokes every token, then replaces `TICKET_KEY` (open tickets stop working as the new version reaches each Cloudflare location, usually within seconds; until then a location still on the old version accepts them), in that order, printing each step. After the new key it checks that the active deployment is one a secret change created (Cloudflare marks it `workers/triggered_by: secret`) and a single version serving 100% that was not in it before the new key: an ordinary rollout racing revoke-all fails this, so do not deploy while it runs. The check cannot tell this upload from another account member's secret change at the same moment, and it cannot see a deployment made after its last read. Rolling back later to a version from before revoke-all brings back the old key, so unexpired old tickets work again until they expire within the hour: run revoke-all again after such a rollback. And any older version left in it, even at 0%, still accepts the old tickets, so it stops and asks you to run setup. From the recorded time on, the Instance creates a token only for an Access sign-in issued after it, so a request that signed in earlier and is still in flight gets no token. That check is in the Worker, so it holds only once the Instance runs this version: run setup first. A failed step stops the ones after it; every step is safe to repeat, so run the command again. It does not secure the identity behind a sign-in: an attacker who holds the Author's email or identity-provider account can sign in again, so secure that account first. After it, create a new token for each Publisher you still trust.
- A token: list ids with `pnpm run token list --config .instance/production.json`, then run `pnpm run token revoke <id> --config .instance/production.json` for each affected token. Substitute your Instance's config file, or omit `--config` for `instance.json`. You can also revoke on `/tokens` or with `htmlgate tokens revoke <id>`. Revocation stops the token on its next request. Every token has the Author's full power over Shares and tokens, so use the trusted Author's `/tokens` page or the Operator's token command when the Publisher's token is compromised; neither needs that token.
- A person: remove them from `allowlist` in the affected Instance's file and run `pnpm run setup --config .instance/production.json` (substitute that file). They are out from the next request after the deploy, open tickets included. The Author is always allowed; removing an Allowlist entry cannot contain a compromised Author identity.
- Access sessions: in Cloudflare Zero Trust, use **Team & Resources > Users > Action > Revoke** for the affected user, or **Access controls > Applications > Configure > Revoke existing tokens** for the Instance's application, as described in Cloudflare's [session-management docs](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/). An active identity can sign in again; secure or disable it as appropriate. Access logout or revocation alone does not revoke htmlgate tickets.
- Ticket URLs: an existing ticket can read its Version for up to one hour while its person remains allowed and the Share and Version remain available. To invalidate all existing tickets, the Operator can replace `TICKET_KEY` in the Worker's dashboard secrets or with the [Wrangler secret command](https://developers.cloudflare.com/workers/wrangler/commands/workers/#secret-put) below. It deploys the secret change immediately; use the generated config for the intended Instance. Generate the replacement directly into secret stdin, never print it to the terminal or save it to a file. Viewers reload the Gated Share's page for a new ticket.
- Someone hammering a public link: make the Share gated (`htmlgate gate <slug>`) or delete it (`htmlgate delete <slug>`); both hold from the next request. To block the caller, add a WAF custom rule on the zone (Security, WAF, Custom rules) that blocks their IP address or network. An Instance without a `domain` has no WAF.

```sh
node --input-type=module -e 'import { randomBytes } from "node:crypto"; process.stdout.write(randomBytes(32).toString("base64url"))' |
  pnpm exec wrangler secret put TICKET_KEY --config .instance/<name>.wrangler.jsonc
```

Per-token revocation, Allowlist changes, Access session revocation and ticket-key rotation are also separate actions. `revoke-all` runs the three that end credentials one after another, not as one transaction; key rotation alone does not revoke Publisher tokens. With guest sign-in enabled, it verifies both Access applications against the active Worker and revokes both sets of sessions before revoking Publisher tokens. Verify containment from the trusted device without logging credentials; review and revoke any other affected credentials. Token creation requires the Author's signed-in identity or the Operator's token command.

The Operator's `token revoke <id>` distinguishes a newly revoked token from one already revoked. An unknown ID fails. For a deployed Instance, `token revoke-all` verifies that the two tools target the same account, that the Access application belongs to the Worker, and that the active deployment and generated config agree on the audience and storage. If ownership verification fails, confirm the target before retrying. Against `--local`, the command acts on local tokens only.

## Recovery

Keep canonical originals outside the Instance: the HTML source or the static site's source and reproducible build. Recover lost content by republishing from those originals with `htmlgate publish <page.html|site.zip|folder>`. Publish as a new Gated Share when the old Share is missing, deleted or expired, and send the replacement link to the intended viewers. Use `--slug` only for a still-live Share whose audience and history you have verified. Honor earlier erasures and check the new Share's visibility and expiry before sharing its link.

Setup creates no paired backup of D1 and R2. Cloudflare's [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) restores database rows for up to 7 days on Workers Free or 30 on Paid. It leaves the R2 bucket exactly as it was. Bodies that were already purged remain missing, and bodies uploaded after the rollback point may lose their Version or trash row. A live restore rehearsal has not been performed on an Instance.

1. **Contain HTTP traffic.** Confirm the Cloudflare account, Worker, database UUID, bucket and all serving hostnames. Block the whole Instance before the Worker with a temporary WAF block on a Custom Domain. Disable any alternate ingress, including workers.dev on an Instance without a Custom Domain. Verify externally that the Instance is unreachable on every hostname, including Public Share, API and ticket URLs, and stop publishers and direct D1/R2 writers. Access logout leaves some of those paths open. If the Author later needs the Instance to erase a Share, open a narrowly restricted recovery path for the trusted Author only and close it again after erasure.
2. **Pause scheduled cleanup separately.** Record the exact schedule, then remove the Worker's Cron Trigger in the Cloudflare dashboard. Verify that Trigger Events shows no configured schedule. Allow the full documented propagation window and enough time for any last scheduled invocation to finish. Cloudflare currently allows up to 15 minutes for each. Check Past Cron Events for invocation times and outcomes, and verify in-flight HTTP requests, background writes and uploads have completed or been stopped. Recheck the schedule before proceeding. A quiet error log by itself is insufficient. Keep the restore on hold if quiescence is uncertain, and avoid running setup during the pause because it restores the schedule. [Cron Trigger propagation](https://developers.cloudflare.com/workers/configuration/cron-triggers/) · [Workers duration limits](https://developers.cloudflare.com/workers/platform/limits/).
3. **Record the pre-restore state.** Privately retain the known revoked token IDs, erasure slugs and times, a D1/R2 inventory as described below, and each Share's access state: `SELECT slug, public, read_scope, recipient_emails, deleted_at, expires_at, latest_version FROM shares ORDER BY slug` and `SELECT slug, n FROM versions ORDER BY slug, n`, read the same way as the inventory. Save the current bookmark with `pnpm exec wrangler d1 time-travel info <name>-db --config .instance/<name>.wrangler.jsonc`. Obtain the Operator's approval of the exact database and recovery point. The restore overwrites D1 in place and cancels in-flight D1 queries. Run `pnpm exec wrangler d1 time-travel restore <name>-db --bookmark=<approved-bookmark> --config .instance/<name>.wrangler.jsonc` and record the previous-state bookmark returned by the command. It can undo the D1 restore. Any R2 deletion during recovery is irreversible through Time Travel.
4. **Reconcile D1 and R2 before allowing cleanup.** Repeat the inventory and compare it with the pre-restore inventory. A Version missing its object has no recoverable served body without an original. Republish verified originals as needed. Stop on an R2 key found in both `versions` and `trash`, since cleanup could delete a referenced body. Investigate objects in neither table against the pre-restore inventory and approved retention or erasure records. Identify every missing or unmatched object and resolve it or keep the affected recovery offline. Decide any R2 deletion separately, rechecking exact keys and references while writes are paused.
5. **Reapply revocations, erasures and Share changes.** The restored database can make previously revoked tokens valid, erased Share rows visible again, and undo every change made after the recovery point: a deletion, a switch from Public to Gated, an earlier expiry or a deleted Version comes back as it was. Read the same two queries again and compare them with the pre-restore capture, and restore the current visibility and recipient list for every Share before reopening. Treat these snapshots as private data. Reapply other differences too: delete a Share again or switch it back to Gated through the API, and give a Share whose expiry now lies in the past or under a minute away (the API refuses such a date) a soft delete instead. The API cannot delete a single Version, so for a Version that must stay gone, have the Author erase the Share and republish the Versions to keep from their originals. Reapply token revocations using the controls above. If the original revocation list is incomplete, revoke all existing tokens before issuing replacements. Revoke affected Access sessions and rotate the ticket key as needed, then verify the scheduled trigger is still disabled. For each previously erased Share, confirm its records (including any legacy body) and all R2 objects under `bodies/<slug>/` are absent. Have the Author erase returned Share records through the Instance's own pages, and verify background cleanup completed. If the Share row is already absent but an object remains, review that exact object with the Operator before deleting it. Keep access contained if the erasure history or verification is incomplete.
6. **Verify and reopen.** Verify from the restricted recovery path that expected Gated and Public Shares and their bodies work for the intended audience, denied credentials stay denied, and erased content is absent. Run the storage report below, restore the recorded cron schedule while HTTP is still contained, and observe a successful cleanup run. Recheck reconciliation and protective settings. Remove HTTP containment only after those checks pass, then confirm the same access outcomes externally. If you revert to the pre-restore bookmark, repeat reconciliation and these checks for that state too.

### Read-only D1/R2 inventory

Use `pnpm run storage:inventory --config instance.json --json` to reconcile object keys. The scanner reads pagination metadata from the pinned `cf` command and stops with an error if a listing lacks a terminal page or repeats a cursor. Discard partial results and retry the complete scan after resolving the error.

Run with writers and scheduled cleanup stopped so the two inventories describe a stable state. In the intended Instance's D1, read `SELECT body_key, size FROM versions ORDER BY body_key` and `SELECT body_key, size, due_at FROM trash ORDER BY body_key` with `pnpm exec wrangler d1 execute <name>-db --remote --config .instance/<name>.wrangler.jsonc --json --command "<SELECT>"`. For large results, page by the last `body_key` in each table. List bucket object metadata with `cf r2 objects list --bucket-name <name>-bodies`. Follow each returned cursor with `--cursor` until the listing is complete. Use the same account for both and keep object keys and inventory output private.

Compare by key. Every Version should have an R2 object of its recorded size. A `trash` row can represent an upload reservation or a deletion in progress, so its object can be absent. An object with no Version or trash row is untracked. The aggregate storage report cannot detect any of these discrepancies.

## Sites and tickets

- A site is published as a zip or a folder with an `index.html` at its top. The Worker checks the whole zip before storing it: no path out of the site, no links, no overlapping entries, every file inflating to exactly its declared size and CRC-32, and the limits in the README. Publishing a large site needs Workers Paid: that check takes more than Workers Free's 10 ms of CPU.
- A Public site's files answer at `/p/<slug>/<version>/<path>`. A Gated site's files answer at `/f/<ticket>/<path>`, because a Share runs in an opaque origin and its own requests never carry the Access cookie. The Worker issues a ticket only after verifying a person's Access token, seals it with `TICKET_KEY` (AES-GCM, bound to this Instance's Access audience), and makes it last an hour. Each file request checks the seal, the hour, that the person is still on the Allowlist, and that the Share is still live and the Version still kept.
- A ticket is a bearer permission: whoever has its URL can read that Version's files for up to an hour, while its person stays on the Allowlist. Signing out of Access or revoking Access sessions does not end it; rotating the key does (see **Stop a caller** above). Ticket URLs appear in the Viewer's browser history, and can appear in the Workers logs: in an unexpected error's record, and in every request's if you turn invocation logs on.
- Every site file is served with the same sandbox CSP as a page, `Referrer-Policy: no-referrer`, `nosniff`, `no-store`, a content type from a fixed table, and `Cross-Origin-Resource-Policy: cross-origin` with `Access-Control-Allow-Origin: *`: the opaque-origin page loading them is cross-origin by definition, and the URL itself is the permission.
- Measured in Chromium: a site's stylesheets, images, module scripts and `fetch()` of its own files load; a frame of the site's own page does not (`frame-ancestors 'self'` does not match the opaque origin that frames it). Links must be relative.

## Why R2

htmlgate requires R2, and keeps it. The question was whether an Instance could run without the R2 subscription:

- It would not spare an Operator the payment details: Zero Trust's Free plan asks for them too.
- Bodies in D1 would mean one product less and faster bodies (one round trip instead of two), but storage would fall from R2's 10 GB free to 500 MB per database on Workers Free (10 GB on Paid), a row holds at most 2,000,000 bytes so pages and zips would be split across rows, a site's files would lose ranged reads, and D1 Time Travel would keep deleted bodies restorable for up to 30 days.
- R2 as an option, with D1 as a fallback, would mean two storage paths and twice the tests for one dashboard step.

## Not yet in 0.1

- Restoring a deleted or expired Share. Deleting a Share hides it everywhere but keeps its rows and bodies until its expiry; then the hourly cleanup deletes its bodies for good and keeps its row, marked deleted. To remove a Share at once, record included, the Author erases it. See [privacy.md](privacy.md).
- A Deploy to Cloudflare button. It cannot create the Access application.
- Proof that Workers Free is enough.

## Storage

- Each Version's body is one private object in the `<name>-bodies` bucket: a page's HTML, or a site's zip exactly as published, whose file index (path, offset, sizes) is in the Version's row. Nothing in the bucket is public. Every read goes through the Worker, so the gate and the sandbox header always apply.
- **Expiry.** Every hour the Worker purges up to 150 expired Shares: their bodies are queued in `trash` and their Versions deleted in one transaction, and the Share's row is marked deleted with its title, description, tags, recipient emails and expiry time scrubbed. The trash drain processes up to 400 due bodies per run (eight batches of 50). Erase sweeps can also page through R2. Remaining work and failures are retried on later runs. Cloudflare publishes separate [Workers subrequest limits](https://developers.cloudflare.com/workers/platform/limits/#subrequests) and [D1 query limits](https://developers.cloudflare.com/d1/platform/limits/). Backlog or failures can delay physical deletion beyond an hour; there is no guaranteed deletion deadline. An expired Share answers as missing from the moment it expires, whether or not the cleanup has run.
- The database's `trash` table tracks bodies that left the 20-Version window and uploads not yet claimed by their publish, keyed with a per-write random `nonce` (`migrations/0008_trash_nonce.sql`) so concurrent cleanup workers cannot drop a freshly re-ledgered row. The Worker attempts to delete due bodies after writes and during hourly cleanup. They count toward the storage cap while their rows remain (each with the 20 KiB floor). Use the [inventory](#read-only-d1r2-inventory) to detect untracked objects.
- **What the cap counts.** Each Version counts its body plus, for a site, its file index in D1, with a 20 KiB minimum. The cap also counts the `trash` ledger (with the same 20 KiB floor per row), including reservations. Expired Share tombstones can remain after their Versions are removed and no longer contribute to the publish cap. Monitor their count and physical D1 usage separately.
- **The storage cap includes active upload reservations.** A publish reserves room before it uploads, in the same database statement that checks the cap, so concurrent publishes with unexpired reservations cannot pass it together. Reservation creation, claim, and cleanup use the database's execution-time clock; a delayed write cannot claim a body after expiry.
- **The one-hour reservation limit:** an upload that finishes after its reservation expires can temporarily put the bucket over the cap. Its write is refused, the body is re-ledgered, and cleanup retries its deletion. If the Worker stops before re-ledgering, that object can remain untracked and no longer count toward the cap. 0.1 has no bucket sweep for it.
- **The old `versions_d1_legacy` table** holds bodies from before bodies moved to R2; it is empty on a fresh Instance. The Worker never serves these bodies. Hourly expiry cleanup leaves them in D1. Author erasure removes the copies for the erased Share. Drop it when you no longer need it:

  ```sh
  pnpm exec wrangler d1 execute <name>-db --remote --command "DROP TABLE versions_d1_legacy"
  ```

To check the tracked storage and cleanup backlog, run this read-only aggregate query on the intended Instance:

```sh
pnpm exec wrangler d1 execute <name>-db --remote --config .instance/<name>.wrangler.jsonc --command="$(cat scripts/storage-status.sql)" --json
```

`tracked_bytes` is the sum of `version_bytes` and `trash_bytes`, including upload reservations. It is the amount charged against the Instance's publish cap. Check D1 and R2 usage in Cloudflare for physical storage. `retained_expired_share_count` includes `expired_tombstone_count` (deleted rows with no Versions) and `due_expired_share_count` (expired Shares still holding Versions). `due_trash_count` excludes reservations with a future due time. Each `oldest_due_*_at_ms` is a Unix timestamp in milliseconds, or `null` when that queue is empty. Compare it with `measured_at_ms` to see how long the oldest item has waited. The report contains only counts, sizes and timestamps.

To inspect tracked vs actual D1/R2 state in read-only mode (including CAS `blobs`, `version_blobs`, `blob_grants`, and active `share_keys`), run `pnpm run storage:inventory -- --config .instance/<name>.wrangler.jsonc`. For the raw tables, use `--command=...` instead of `--file`, because Wrangler sends a remote `--file` through its import workflow, which can interrupt access and returns import metadata.

## Speed

Use `pnpm run bench --cold` for a local Chrome trace at 375 and 1280 CSS pixels. This mode refuses live targets, uses synthetic data, and prints one JSON record per navigation. The wire totals include HTTP headers and bodies. They exclude transport overhead. The regular benchmark still measures warm p95 load times.

Live benchmarks (`pnpm run bench --live <instance-url>`) accept HTTPS, or HTTP only at `localhost`, `127.0.0.1` or `[::1]`. URLs with credentials, a path, query or fragment are rejected before using `HTMLGATE_TOKEN`. Authenticated benchmark and smoke requests do not follow redirects. Each tool soft-deletes only the valid slugs returned for its own fixtures; a failed visibility check still triggers cleanup, and an unsuccessful DELETE fails the run. A benchmark's speed verdict is valid only after cleanup succeeds; smoke reports cleanup alongside its other checks. Benchmark navigation data must include finite, ordered timestamps, a completed load event and a valid HTTP status; incomplete or malformed data fails the run before a speed verdict.

Smoke accepts a sign-in redirect only to an HTTPS `<team>.cloudflareaccess.com` hostname, without credentials or a non-default port. Text in a URL path or query cannot establish that it is Access. Each smoke request, including reading its response body, has a 10-second deadline; a stalled endpoint fails its check and cleanup is still attempted.

A page costs one D1 query; a Share's body costs one D1 query and one R2 read. Both are round trips from the Cloudflare location nearest the visitor to where the database and bucket live, so they set how fast a page can be:

- Measured on a deployed Instance (D1 and R2 in eastern North America, no read replicas) from Brazil on 2026-10-08, median time to first byte: about 167 ms for a page with one D1 query, about 327 ms for a Share's body (the R2 read adds about 160 ms). A viewer page loads both. Locally (`pnpm run bench`) the same pages take 10 to 40 ms, which is the Worker's own cost.
- **Placing the Worker next to its database does not help.** With `placement.region` set to `aws:us-east-1` (the Worker ran in IAD), the body got 47 ms faster and every one-query page 45 to 55 ms slower; a viewer visit was the same.
- The Workers Cache API cannot cache bodies: it is not available to a Worker behind Cloudflare Access. D1 read replicas would let a re-gated Share stay public on a lagging replica, so htmlgate does not use them.
- To serve visitors in one region faster, create the Instance's database and bucket near them before the first setup. Use `pnpm exec wrangler d1 create <name>-db --location <hint>` (`weur`, `eeur`, `enam`, `wnam`, `apac`, `oc`) and `pnpm exec wrangler r2 bucket create <name>-bodies --location <hint>`, then explicitly [pin the resources](#reusing-pre-created-storage). D1 has no South American location.
