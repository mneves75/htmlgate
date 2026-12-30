# htmlgate

Private HTML hosting that you run in your own Cloudflare account, made for agents. A Publisher, usually an agent, publishes a **Share** (one HTML page, or a static site) and gets a URL. People open it after signing in, unless you make that one Share public. Every Share expires.

- **The Worker is the gate.** Cloudflare Access runs the sign-in page. The Worker verifies its signed token and checks the Allowlist itself on every request, so a removed person is out on their next one. A Share that is gated, deleted, expired or never existed gives the same 404.
- **Share HTML is isolated.** It runs under `Content-Security-Policy: sandbox` without `allow-same-origin`: its scripts cannot read the reader's cookies or act as them. They can still send what the Share contains to another site.
- **Bodies are private R2 objects, and metadata is in D1.** A folder's files are stored once each, so a new Version uploads only what changed.

## Who can open a Share

| Visibility | Who |
|---|---|
| Gated (the default) | Anyone on the Allowlist, signed in |
| Private | Only you, the Author |
| Restricted | The signed-in people listed on that Share, also from outside the Allowlist if you turn on [guests](docs/operator.md#guests) |
| Public | Anyone with the link, `/p/<slug>` |

Making a Share public opens **every Version it keeps**, and later ones too, until you gate it again. To show only the current content, publish it as a new Share and make that one public. A public link previews with the Share's title, description and a card, and asks search engines not to list it. A gated link (`/s/<slug>`) never previews.

A Share keeps its latest 20 Versions. It expires 30 days after its latest publish, unless you or the Publisher set another date. Deleting it only hides it; **Erase**, on its page, removes it for good. [What an Instance keeps about people](docs/privacy.md).

## Set up

You need a Cloudflare account with R2 and a Zero Trust organization (both ask for payment details and include a free allowance), Node 26 and pnpm.

```sh
pnpm install
pnpm exec wrangler login && pnpm exec cf auth login   # the same account in both
cp instance.example.json instance.json                # your name, your email, the people you allow
pnpm run setup                                        # safe to run again; it also updates
pnpm run token create laptop                          # prints a token once
```

[docs/operator.md](docs/operator.md) has the settings, updates, costs and what to do when something breaks.

## Publish

```sh
brew tap mneves75/htmlgate https://github.com/mneves75/htmlgate.git && brew install mneves75/htmlgate/htmlgate
htmlgate login https://html.example.com
htmlgate publish page.html --title "My page"
htmlgate publish ./dist --title "My site"      # a folder with an index.html
```

[packages/cli](packages/cli/README.md) has the other commands and the install without Homebrew. `GET /api/onboard` on your Instance describes the API. Agents can use the skill in [skills/htmlgate](skills/htmlgate/SKILL.md).

A page is at most 2 MiB. A site is at most 1,000 files, 5 MiB a file and 25 MiB in all; a zip is at most 10 MiB. A site's links must be relative (`css/style.css`, not `/css/style.css`), and it cannot frame its own pages.

## If a token leaks

A `full` token can do everything to every Share, a `publisher` token can publish and update its own Shares, and a `slug_writer` token can only add Versions to one Share. None can create a token.

1. Revoke it on `/tokens`, or with `pnpm run token revoke <id>`. It stops on its next request.
2. `htmlgate list --public` shows what is public now, and `htmlgate versions <slug>` which token wrote each Version.

Revoking undoes nothing, and nobody can recall a copy that someone already fetched.

## Threat model

Security reviews and tests are scoped to this list.

- **Defended:** anyone on the internet; a signed-in reader, who reads only what the table above allows; a token holder, who can do only what the token's role allows, within the storage cap and size limits; a Share's own HTML and files; a zip built to attack the Worker (paths out of the site, links, overlapping entries, sizes that lie); files that a cloned repository plants for the CLI to publish, such as a link to a secret.
- **Accepted:** a gated site's files are served under a ticket, a URL that reads that one Version for up to an hour, because a sandboxed page's requests carry no cookie. Whoever holds the URL can use it while the person it was made for may still read the Share, even after they sign out. The Share's scripts can read it, and it stays in the browser's history. `pnpm run setup --rotate-ticket-key` ends every ticket. A read already in flight when a token is revoked still answers.
- **Not defended:** whoever controls the Cloudflare account; someone who can write to your working tree while the CLI publishes it; an attacker on the network during a browser's first plain `http://` visit; availability under attack, since Cloudflare's rate limits are approximate.
- **Known gap:** an upload that takes longer than an hour can pass the storage cap for a while, and can leave an object that only `pnpm run storage:inventory` finds.

## Licence

MIT, in [LICENSE](LICENSE). [packages/cli/LICENSE](packages/cli/LICENSE) also keeps the notice of the code the CLI started from. Inspired by [htmlbin](https://github.com/utsengar/htmlbin) by Utkarsh Sengar; its server has no licence, so no code was taken from it.
