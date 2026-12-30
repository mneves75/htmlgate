# htmlgate

Agent-first HTML hosting that you run in your own Cloudflare account. A Publisher, usually an agent, publishes a Share (one HTML page, or a static site from a zip or a folder) and gets a URL. People open it after signing in, unless you make that one Share public. Every Share expires, 30 days after its latest publish unless you say otherwise.

## How it works

- **Metadata in D1, bodies in R2.** Each page Version or legacy site ZIP is one private R2 object; content-addressed directory sites (`site_cas`) deduplicate immutable SHA-256 blobs under an author-scoped R2 prefix (`blobs/<sha256(author)>/...`) so unchanged assets upload once across Versions. Every read goes through the Worker, so the gate and the sandbox apply. Bodies that leave the 20-Version window (or reach 0 references) are queued for deletion. Scheduled cleanup also removes expired Shares' bodies when enabled.
- **A Share can be a site.** Publish a zip or a folder with an `index.html` at its top, and the Share opens there; its pages load their CSS, scripts, images and data by relative links. Directories default to incremental CAS delta sync (`--zip` opts into single-archive zips). The CLI checks up to 1,000 distinct file digests together and compresses the manifest when the Instance supports it and compression saves bytes. Each file is verified against its declared size and SHA-256 checksum (or ZIP CRC-32), and served from R2 with one ranged read.
- **Every Share expires.** 30 days after its latest publish by default (`expiryDays` in `instance.json`; 0 means never). A Publisher can set a date, or never, and that date then stays — unless the Operator configures `maxExpiryDays` (1 to 3650), which caps every Share's expiry, refuses `never`, and shortens any existing longer expiry on subsequent `PUT` or `PATCH` writes without `expires_at`. From its expiry a Share answers as missing everywhere. The hourly cleanup deletes its bodies when scheduled cleanup is enabled.
- **One Instance per person.** You deploy your own copy, an Instance, into your own Cloudflare account. Nobody else holds your credentials.
- **Every Share starts gated.** Only people on the Instance Allowlist can open it after signing in through Cloudflare Access, unless `defaultVisibility` is set to `"private"` in `instance.json` (which starts newly published Shares as Author-only). Making a Share public opens all its retained Versions, including earlier Gated drafts, and later Versions stay public until you gate the Share again. To publish only the intended Version, publish it as a fresh Share first. Gating takes effect on the next request. Copies that people already downloaded can remain with them.
- **The Worker is the gate.** Access runs the sign-in page. The Worker verifies the signed Access token on signed-in page requests and checks the Allowlist itself. A removed person loses Gated access on their next request after the update. The Worker also checks the Allowlist when it serves files under a Ticket.
- **Share HTML is isolated.** It is served under a `Content-Security-Policy: sandbox` header with no `allow-same-origin`, so a Share's scripts run in an opaque origin, even when the Share is opened directly. They cannot read the Viewer's cookies or act as the Viewer. They can still send what the Share itself contains to another site, so the isolation protects the Viewer, not the Share's own content.
- **A Gated site's files come by ticket.** A Share's own requests never carry the Access cookie, because the sandbox gives it an opaque origin; so a site's CSS or images could not load through Access. When the Worker has verified a signed-in person, it frames the site under a ticket: an hour-long, sealed permission to read that one Version's files, naming the person without showing who it is. Every file request checks the seal, the hour, that the person is still on the Allowlist and that the Share is still live.
- **The Author can erase a Share for good.** From the Share's page (Erase), or by its link on the home, the Author can erase even a Share already deleted. The links stop working as soon as the Instance removes its Versions and record. The Instance queues physical deletion of the bodies. Scheduled cleanup retries failed deletions when enabled. There is no guaranteed deadline. Deleting with a Publisher Token hides a Share. See [retention and erasure](docs/privacy.md).
- **A refused Share looks missing.** A Gated Share, a deleted Share, an expired Share and a slug that never existed answer the same way.
- **HTTPS only.** Over plain http an Instance answers no API request and no change (`403 https_required`, so a token sent in clear fails loudly instead of working), and sends a page visit to its https address. Every answer carries `Strict-Transport-Security`. Plain http stays open only on `localhost`, `127.0.0.1` and `[::1]`, for `wrangler dev`.

| Path | Who | What |
|---|---|---|
| `/s/<slug>`, `/s/<slug>/raw` and `/s/<slug>/pdf` | signed-in readers authorized for this Share | viewer, raw HTML or printable PDF |
| `/f/<ticket>/<path>` and `/c/<ticket>/raw` | whoever holds the ticket, for up to an hour | a Gated site's files, or ticketed raw HTML on optional `contentDomain` |
| `/p/<slug>`, `/p/<slug>/raw` and `/p/<slug>/pdf` | anyone | Public Shares only (viewer, raw HTML, or printable PDF export) |
| `/p/<slug>/<version>/<path>` | anyone | a Public site's files |
| `/api/*` | Publishers, with a token | the Publisher API |
| `/`, `/shares/<slug>/settings`, `/tokens` and `/metrics` | signed in; the Shares board, Share settings, tokens and view counts for the Author only | home (searchable, filterable, grouped, paginated, resizable Shares board), Share audience/tags settings, token management, views per Share |
| `/ui/api/*` and `/assets/app.<hash>.js` / `.css` | signed-in Author on the management audience only | Author UI JSON API and split per-route, per-locale content-hashed vanilla TypeScript bundles |

## Requirements

- A Cloudflare account. Workers Free should be enough for pages, but it is **untested**: 0.1 has only run on Workers Paid. Publishing a large site needs Workers Paid: the Worker reads and checksums every file of the zip, which takes more than Free's 10 ms of CPU.
- An R2 subscription on that account, for Share bodies. It is added once in the dashboard (Storage & databases, R2, then the checkout) and includes 10 GB-month of storage and millions of operations free each month; beyond that R2 bills storage and operations. The storage cap below limits what is stored, not how often it is read. htmlgate needs R2: it holds bodies D1 cannot (a row is at most 2 MB, a database 500 MB on Workers Free) and serves a site's files with ranged reads. Dropping it would not spare you payment details, because Zero Trust asks for them too.
- A Zero Trust organization on that account, for sign-in. Cloudflare asks for payment details even on its Free plan.
- Node 26 and pnpm. `pnpm install` brings the pinned Wrangler and Cloudflare's [`cf`](https://github.com/cloudflare/cf) CLI, and setup runs those, never a global copy. Log in to both (`pnpm exec cf auth login`, `pnpm exec wrangler login`) on the same account; setup checks it.

## Set up an Instance

```sh
pnpm install
cp instance.example.json instance.json   # your name, your email, the people you allow, "en" or "pt-BR"
pnpm run setup                           # safe to run again; it also updates
pnpm run token create laptop             # prints a token once
```

[docs/operator.md](docs/operator.md) explains each step, what it changes on your account, and how to change the Allowlist, update or remove an Instance. [docs/privacy.md](docs/privacy.md) lists what an Instance stores about people, where, and for how long, for the privacy notice you owe them.

For pre-production checks, give staging a separate Instance file with `"staging": true` so setup leaves its scheduled cleanup off.

## Install with Homebrew

Homebrew is the install path on macOS. Do not install both the Homebrew and npm versions.
This repository is its own tap. The formula builds from a deterministic CLI-root source archive committed under
`Formula/sources/`, named by its SHA-256. Homebrew verifies the top-level `sha256` before
compilation; the tap-local download needs no GitHub credentials. Formula `revision 1`
distinguishes the rebuilt `<version>_1` installation from any older installation of the same version.

```sh
brew tap mneves75/htmlgate https://github.com/mneves75/htmlgate.git
brew install mneves75/htmlgate/htmlgate
brew upgrade mneves75/htmlgate/htmlgate
```

From this checkout, `pnpm run cli:install` installs or upgrades the CLI, refreshes only this tap,
fetches its tags, requires a clean tap at `origin/main`, and checks the formula, source archive
and approved CLI inputs against this checkout and the readable release tag before installing. It stops if the tap has edits or local commits, cannot
fast-forward, or lacks the release tag. It then checks the linked `<version>_1` receipt, compares the installed JavaScript, package and
documentation bytes with a build from the verified archive, runs version/help checks, and checks the first
`htmlgate` on PATH, which must be exactly `<brew --prefix>/bin/htmlgate`, even if another binary
reports the same version. Remove a shadowing npm binary with `npm uninstall -g @htmlgate/cli`;
otherwise adjust PATH so Homebrew's bin comes first. Homebrew provides Node 26.

Release order: finalize the version and CLI inputs, run `pnpm run cli:formula`, commit the
source archive and formula with the release source, run gates, tag, publish, deploy, then run
`pnpm run cli:install` on the owner's machine and report its receipt and artifact checks.
Regenerate after any CLI source or documentation change; the release suite rejects stale bytes.
The stable tag and a staging alias identify the same source commit; no beta package rebuild is needed.
An existing tag pointing to different source is a release failure, never an installer bypass.

## Publish

Publish with the `htmlgate` CLI, [packages/cli](packages/cli). For machines without Homebrew,
the alternative is npm. It is not on npm yet, so install it from this repository:

```sh
pnpm run build:cli && npm install -g ./packages/cli
```

Create a token on your Instance's token page, then sign the CLI in. It checks the token before it saves it, in your user's config, never in a project:

```sh
htmlgate login https://html.example.com               # your domain, or <name>.<subdomain>.workers.dev without one; paste the token when asked
htmlgate publish page.html --title "My page"
htmlgate publish ./dist --title "My site"             # a folder with an index.html; CAS delta sync by default (--zip opts out)
htmlgate publish site.zip --expires 7d                 # a zip; the Share expires in 7 days (or a date, or never)
htmlgate publish report.html --key nightly --title "Nightly"  # atomic named-key upsert (use --if-match for CAS optimism)
htmlgate clone <slug> --title "Public release"         # clone of a Share or Version, with the Instance's default visibility (zero-copy for CAS sites)
htmlgate diff <slug> 1 2                               # files changed between two CAS site Versions
htmlgate public <slug>                                 # anyone with the link can open every kept Version
```

With several Instances, put `api_url = "https://..."` in a project's `.htmlgate/config` to choose one there. In CI, set `HTMLGATE_URL` and `HTMLGATE_TOKEN` instead of signing in. [packages/cli/README.md](packages/cli/README.md) lists every command, flag and exit code. The full list of API requests is at `GET /api/onboard` on your Instance. Agents can use the Publisher skill in [skills/htmlgate/SKILL.md](skills/htmlgate/SKILL.md).

## Sharing a link

Choose who can open a Share. Existing links keep their setting, while newly published Shares start **Gated** (Instance Allowlist) by default or **Private** (Author-only) when `defaultVisibility` is `"private"`, until the Author changes their settings.

| Visibility | Who can read |
|---|---|
| Gated | The Author and signed-in people on the Instance Allowlist |
| Private | The signed-in Author |
| Restricted | The Author and signed-in people whose email is listed for this Share |
| Public | Anyone with the public URL |

For recipients outside the Instance Allowlist, the Operator enables guest sign-in on the custom domain. The Author sends the link to the recipients. Editing the recipient list takes effect on subsequent reads, including requests that use an existing site ticket. [Guest sign-in setup](docs/operator.md)

```sh
htmlgate settings <slug> --visibility restricted --email reader@example.org --metadata project=atlas
htmlgate settings <slug> --visibility private
htmlgate list --metadata project=atlas
```

A **Public** Share's link unfurls with a card: its title, its description, and the Instance's poster image, which every
Instance serves itself at `/p/<slug>/card.jpg` (one branded JPEG, no session needed). `htmlgate publish` and `htmlgate public`
print that link (`/p/<slug>`); a link copied from the address bar while signed in is the gated one (`/s/<slug>`), which
sits behind Cloudflare Access and therefore never previews. That is the point of the gate, not a defect: to preview,
make the Share public. The card carries `noindex`, so a preview is not an invitation for search engines to list it,
and `robots.txt` lets a crawler read `/p/` (and nothing else on the Instance) so unfurlers can find the tags at all.

Use **Public link** on the Author's signed-in view to open the current Version at its shareable address. Once public,
every retained Version is available from the Version list. For concurrent Publishers, use an existing `--slug` or
serialize first publication. `--upsert` looks up a match before publishing and concurrent first writes can create duplicates.

A consumer caches a card per URL. To make it fetch again, change a parameter other than `v` (`?x=2`), because `v`
selects a Version and an unknown Version answers not-found.

## Limits

- A page is at most 2 MiB. A site's zip is at most 10 MiB, with at most 1,000 files of up to 5 MiB each and 25 MiB in all once unzipped; paths are at most 512 bytes. The CLI refuses anything larger before it sends it.
- A site's links must be relative (`css/style.css`, not `/css/style.css`): its files live under their Version's path. A site cannot frame its own pages: they are refused under `frame-ancestors 'self'`, since the frame's parent is the sandbox's opaque origin.
- A Share keeps its latest 20 Versions. Publishing the 21st removes the oldest for good.
- A Share expires `expiryDays` (default 30) after its latest publish, unless a Publisher set a date; a date is from a minute to 3650 days ahead, or never (when `maxExpiryDays` is set, dates are capped at `maxExpiryDays` and `never` is refused).
- The default publish cap is 5 GB of tracked storage. `STORAGE_LIMIT_BYTES` changes it. Each Version counts its body and any site file index, with a minimum of 20 KiB. Reservations and the trash ledger count too. Read [Operator storage](docs/operator.md#storage) for retained metadata, cleanup, and untracked objects.
- A token may make 60 changes a minute. A Share's page counts as viewed at most once a minute per network address (an IPv6 address by its /64). Cloudflare's rate limiter is approximate, and 0.1 promises no availability under attack.

## What a token can do

Tokens carry a role (`full`, `publisher`, or `slug_writer`), optional expiry (`expires_at`), optional `max_expiry_days` ceiling, and `allow_public_write` gating (checked atomically at D1 commit time):

- **`full`**: can create, read, update, change visibility/settings, clone, and delete every Share on the Instance, and list/revoke tokens (`hg_` / root tokens can never create tokens).
- **`publisher`**: can create Shares and read or publish updates to Shares created by its own token ID; cannot change visibility/emails, delete Shares, or touch other tokens' Shares.
- **`slug_writer`**: pinned to a single `share_slug`; can read and publish new Versions only to that Share (and cannot create new Shares or list other tokens); out-of-scope Share requests return `404` without revealing existence.
- **Attenuatable Ed25519 capabilities (`hgcap1d` / `hgcap1p` / `hgcap1b`)**: minted with an Ed25519 root key (`--attenuatable`) and narrowed offline via `htmlgate tokens attenuate` (monotonically restricting role, slug, TTL, `max_expiry_days`, and `allow_public_write`) without network calls; revoking the root ID on `/tokens` or via `htmlgate tokens revoke <id>` stops the entire chain at once.

If a token leaks:

1. Revoke it from the token page, or with `htmlgate tokens revoke <id>` from any other Publisher.
2. List public Shares with `htmlgate list --public`.
3. Look at `changed_by` on each Share to see what the leaked token touched.

Revoking does not undo what the token did, and nothing can recall a copy someone already fetched.

## Threat model

PUT and PATCH preserve fields omitted from the request against the row at commit time, including changes made during an upload. Explicit `description: null` clears the description and `metadata: {}` clears metadata. Concurrent writes to the same supplied field follow commit order.

What htmlgate defends against, and what it does not. Security reviews and tests are scoped to this list.

- **Defended:** anyone on the internet; a Viewer on the Allowlist (reads only what the Allowlist and the Public switch allow); a token holder (everything a token can do, above, and no more: never a token, never past the storage cap or the size limits); the HTML of a Share, and every file of a site (sandboxed, so it cannot act as the Viewer); a zip built to attack the Worker (paths out of the site, links, overlapping entries, sizes that lie); and files a cloned repository plants for the CLI to publish, such as `page.html`, a directory that is a link to a secret, or a link inside a folder published as a site.
- **Accepted:** a ticket is a bearer permission. Anyone holding its URL can read that one Version's files for up to an hour, while the person it was issued to retains read access to that Share; signing out of Access does not end it. A Share's own scripts can read their URL, as they can already read and send the Share's content, and a Share's markup can set its own referrer policy. Ticket URLs appear in the Viewer's browser history, and can appear in the Operator's Workers logs: in an unexpected error's record, and in every request's if they turn invocation logs on. `pnpm run setup --rotate-ticket-key` ends every ticket at once.
- **Not defended:** someone who can write to your working tree, or to a directory above it, while `htmlgate publish` runs. They can already change what you publish. On macOS and Linux the CLI's link check still holds against them; on other systems it is a best-effort check just before the open.
- **Not defended:** the Operator's own Cloudflare account. Whoever controls it controls the Instance.
- **Not defended:** an attacker on the network path during a browser's first visit to a plain `http://` link, before the browser has seen `Strict-Transport-Security`. Only HSTS preloading, the domain owner's choice, closes that first visit.
- **Known gap:** an upload that finishes after its hour-long reservation expires can temporarily exceed the storage cap until cleanup. If its Worker stops before re-ledgering it, that body can remain untracked (see [docs/operator.md](docs/operator.md#storage)).

## Views per Share

An Instance counts how often each of its Shares is opened, on the server, from the request the browser already sends:
no cookie, no script, no visitor identity. The count is one row per Share and UTC day (`share_views`). A count says
how often, never by whom, so the Instance keeps no analytics of people. The Author sees it on the home's board (the
last 30 days on each row) and on `/metrics`, which lists your 500 most recently updated Shares with their 30-day and
all-time counts and a button to open each one. Erasing a Share erases its counts in the same transaction, and the hourly
cleanup erases an expired Share's counts with its bodies.

## The landing page

`site/` is the public page at htmlgate.com: plain HTML and one stylesheet behind a small Worker that sets the headers and redirects. It is not part of an Instance, and an Operator never deploys it.

After editing landing copy or styles, run `pnpm exec vitest run test/site.test.ts`. The browser checks both languages at 320 px and across column changes, including 480 and 481 px. A table can spill into a panel’s padding while the page still fits the screen. See [the reflow plan](plans/024-landing-reflow.md) for the measurements.

The Worker also counts each page a browser opens, in the Workers Analytics Engine dataset `htmlgate_site_page_views`: the page (`blob1`, a missing one as `404`), the status (`blob2`), the country (`blob3`) and the referring site's hostname (`blob4`). It sets no cookie and stores no IP address or browser details; in production, the landing pages also load first-party cookieless analytics (`/_glass/s.js` + `/glass-boot.js`) with no local storage, query/hash stripping, origin-only external referrers, and cleared visitor/session IDs. The privacy notice discloses both. Each Analytics Engine view is one row with its time; Cloudflare keeps them 3 months.

Read them by hand:

```sh
pnpm exec cf analytics_engine sql query --body "SELECT blob1 AS page, SUM(_sample_interval) AS views FROM htmlgate_site_page_views WHERE timestamp > NOW() - INTERVAL '30' DAY GROUP BY page ORDER BY views DESC"
```

```sh
pnpm run site:dev                 # serve it locally
pnpm run site:deploy --preview    # its own Worker on workers.dev, never a domain
pnpm run site:deploy --live       # htmlgate.com and www, always together
```

## Develop

Use the Node version in `.nvmrc`. The release workflow reads the same file.

Type checking and CLI builds use the official native TypeScript compiler, pinned to `7.0.2`.
The mutation-runner and terminology tests use the isolated `typescript-classic@6.0.3`
dependency for the legacy JavaScript compiler API.

```sh
pnpm run build:ui      # bundle `src/ui/` into content-hashed immutable assets (`--check` verifies parity)
pnpm run check         # UI asset parity, AST lint, bounded TLA+ checks, typecheck, and end-to-end tests through `wrangler dev`, including the htmlgate CLI
pnpm run lint          # 9 AST invariant rules plus version/release-date sync (`pnpm run version:sync <ver> [YYYY-MM-DD] && pnpm run cli:formula`)
pnpm run verify:model  # 15 bounded TLA+ models and 66 negative controls
pnpm run storage:inventory -- --config instance.json  # read-only D1 vs R2 orphan/discrepancy scan
pnpm run mutate        # requires an assertion to catch each violation; runner failures are BROKEN
pnpm run bench --cold --extra # supplemental states and flows
pnpm run bench --cold  # local system Chrome, disabled cache, slow network, layout and byte measurements
pnpm run bench         # every page's load time in headless Chrome, the landing's included; fails at 50 ms p95
HTMLGATE_TOKEN=hg_... pnpm run bench --live https://<instance-host>   # the same for a deployed Instance's public pages
HTMLGATE_TOKEN=hg_... pnpm run smoke https://<instance-host>   # live checks on a deployed Instance
node scripts/perf/edge.mjs --base https://<host> --paths /   # time to first byte from here; see docs/perf/
```

The release workflow runs the integration checks and four mutation shards. Each Vitest pool slot gets its own local Worker, D1 database and R2 store. See the [model coverage map](docs/model-coverage.md), [regression inventory](docs/historical-regressions.json) and [transfer measurements](docs/perf/RESULTS.md).

The Author UI uses UI SDK with Preact compat. The Worker filters, sorts and pages each board. The browser reuses the embedded page, cancels superseded reads and retains up to 16 pages in memory for 15 seconds each. Edit the source under `src/ui/`, then run `pnpm run build:ui` to refresh the checked-in assets.

## Licence

MIT, in [LICENSE](LICENSE). [packages/cli/LICENSE](packages/cli/LICENSE) also keeps the MIT notice of code the CLI started from, as that licence requires.

## Inspiration

Inspired by [htmlbin](https://github.com/utsengar/htmlbin) by Utkarsh Sengar. The htmlbin server has no licence file, so no code was taken from it.
