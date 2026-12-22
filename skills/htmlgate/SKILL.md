---
name: htmlgate
description: Publish an HTML page, or a static site from a folder or a zip, as a Share on the user's own htmlgate Instance and return its URL. Use when the user asks to publish, share or host an HTML page, site, report or explainer on their htmlgate, to change when a Share expires, or to make a Share public or gated again.
---

# Publishing to htmlgate

htmlgate is the user's own private HTML host on their Cloudflare account. You publish a Share, one HTML page or a static site, and get back a URL. By default only people the user named on the Allowlist can open it, after signing in, until the user asks you to make it public. An Instance can instead start new Shares private, open only to the Author. Every Share expires: by default 30 days after its latest publish.

## Before you publish

- You need the `htmlgate` CLI (`htmlgate --version`). On macOS, the user installs it via Homebrew (`brew tap mneves75/htmlgate https://github.com/mneves75/htmlgate.git && brew install mneves75/htmlgate/htmlgate`, or `pnpm run cli:install` from a checkout); on other machines without Homebrew, install from the repository with `pnpm run build:cli && npm install -g ./packages/cli`. You also need the Instance URL and a token (`hg_` or an Ed25519 capability `hgcap1d.`/`hgcap1b.`). The user creates the token on their Instance's `/tokens` page (choosing role `full`, `publisher`, or `slug_writer` and optional TTL / `max_expiry_days` / `allow_public_write` / `--attenuatable`) or with `pnpm run token create <name>`.
- Check whether the CLI is already signed in before you ask for anything: `htmlgate status` exits 0 when it is and the Instance accepts the token, 2 when it is not, and 8 when the Instance cannot be reached. It says which Instance it uses. It never prints the token.
- A token's authority matches its role (`full`, `publisher` for its own Shares, or `slug_writer` for a single slug). Never print it, log it, pass it as a command argument or put it in a Share. Never ask for it in chat: ask the user to run `htmlgate login <instance-url>` and paste it there, or issue an attenuated sub-agent capability via `htmlgate tokens attenuate`.

## Publish

Inside the project directory:

```sh
htmlgate publish page.html --title "Short title" --description "One line"
htmlgate publish page.html --title "PR 42" --key pr-42  # atomic idempotent upsert by named key (use --if-match for CAS check)
htmlgate publish page.html --slug <slug>                 # a new Version of that Share; adding --metadata replaces all its tags
htmlgate publish ./dist --title "Report"                 # a site: a folder with an index.html at its top (CAS delta sync; --zip opts out)
htmlgate publish site.zip --title "Report"               # a site from a zip
htmlgate publish page.html --expires 7d                  # or 12h, 2026-12-31, 2026-12-31T18:00:00Z, never
```

For a new Share, the CLI prints the URL `https://<instance-host>/s/<slug>`. A new Share starts with the Instance's default visibility: gated (the Allowlist), or private (only the Author) where the Instance is set up that way. `htmlgate settings <slug>` shows which one a Share has. Add `--output json` for a parseable answer; the CLI picks JSON on its own when it detects a coding agent.

## Other commands

```sh
htmlgate public <slug>                   # anyone with the link
htmlgate gate <slug>                     # no longer public: opens to the Allowlist, even if it was private before `public`
htmlgate settings <slug> --visibility private  # only the Author
htmlgate clone <slug> --title "Public"   # zero-copy fork of an existing Share, with the Instance's default visibility (or --version <n>)
htmlgate diff <slug> 1 2                 # compare CAS manifests between Versions
htmlgate list --public                   # which Shares are public (--metadata k=v filters)
htmlgate versions <slug>                 # the kept Versions and which token wrote each
htmlgate update <slug> --file page.html  # a new Version (page, .zip, or folder); use --if-match "<slug>-v<n>" to prevent clobbers
htmlgate update <slug> --expires never   # change when it expires; a date you set stays through later publishes
htmlgate url <slug>
htmlgate delete <slug>
htmlgate tokens list                     # the Author's tokens (never their secrets)
htmlgate tokens revoke <id>              # it stops on its next request
htmlgate tokens attenuate --role slug_writer --slug <slug> --expires 2h --bearer
```

A token can never create a token. Only the user can, signed in on `/tokens`.

Exit codes: 0 done, 2 not signed in or token refused, 3 forbidden, 4 not found, 5 rate or storage limit, 6 too large, 7 bad arguments, an invalid expiry, a site the Instance refuses, a file reached through a symlink, a broken `.htmlgate/config` or a damaged, symlinked or locked credentials file, 8 network or server error, a redirect, plain http beyond loopback, or an answer that is not the API's (wrong shape, or over 16 MiB), 130 cancelled.

## Rules

- **Make a Share public only when the user asks you to, for that Share.** Explain first that every retained Version will open to anyone with its link and that later Versions will open too while the Share stays public. To share just the current content, publish a new Share without `--slug` or `--upsert`, then make that Share public. A Public Share's URL is `https://<instance-host>/p/<slug>`.
- **Check the audience before updating an existing Share.** A Version added with `--slug`, `update --file` or `--upsert` inherits that Share's visibility. Coordinate concurrent publishers before an audience change. Metadata upsert looks up and writes in separate requests, so a concurrent change can leave duplicates or change the matched Share's audience before the write.
- A page is at most 2 MiB; inline its CSS and data. When a page would need separate files (CSS, scripts, images, JSON), publish a site instead: a folder or zip with `index.html` at its top, at most 10 MiB zipped, 1,000 files, 5 MiB a file. Use relative links (`css/style.css`, never `/css/style.css`). A site cannot frame its own pages. Names starting with `.` and `__MACOSX` folders are left out when zipping a folder, so never rely on a dotfile. Links to other sites work, and opening them in a new tab works.
- A Share's scripts can still send what the Share contains to another site. Never put in a Share anything the user would not want its viewers, or the sites its scripts call, to see.
- A Share runs sandboxed: scripts run, but forms, `alert()` dialogs, downloads, cookies and storage are blocked. Build Shares that need none of them.
- A Share keeps its latest 20 Versions. Older ones are removed for good.
- A Share expires on its own, 30 days after its latest publish unless a date was set, and is then gone for good. When the user wants a Share kept, ask whether to set `--expires never` or a date; do not set it on your own.
- Deleting a Share (`htmlgate delete <slug>`) takes it offline at once. Its data stays in the Instance's storage until it expires, and the CLI has no command to restore it.
