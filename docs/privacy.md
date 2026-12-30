# What an Instance keeps about people

An Instance runs in the Operator's own Cloudflare account, so the Operator owes a privacy notice to the people involved: the Author, everyone on the Allowlist or on a Share's recipient list, and anyone who opens a Public Share. This page says what htmlgate stores, so that notice can be accurate. It is not legal advice.

htmlgate sends nothing to anyone but Cloudflare. It has no third-party analytics, no tracking scripts and no cookies of its own.

## In the database (D1)

| Data | Kept until |
|---|---|
| **Tokens:** the Author's email, each token's name, role and limits, a digest of it (never the token), and when it was created, last used and revoked | For ever, revoked or not. A name cannot be changed later, so leave people's names out of it |
| **Shares:** the Author's email, title, description, tags, visibility, recipients' emails, times, and the ids of the tokens that created and last changed it | Expiry: the cleanup then removes everything but the slug, times, flags, the Author's email and those ids. Erasing removes the row. **Deleting only hides it** |
| **Versions:** size, time, the token that published it, its file list, and any provenance the Publisher sent | It leaves the latest 20, or its Share expires or is erased |
| **Files of folder sites:** hash, size, path and type, with the Author's email | No Version uses the file |
| **Views:** how many times a Share's page was opened each UTC day. No visitor, address or cookie: a count says how often, never by whom | The Share expires or is erased |
| **Housekeeping:** publish keys, bodies waiting to be deleted, slugs waiting for cleanup, and the time of the latest `revoke-all` | The work is done; the last one stays |

An Instance from before bodies moved to R2 may still have the table `versions_d1_legacy` with old HTML. Only erasing a Share removes its copies: drop the table when you no longer need it.

To count views only once a minute, Cloudflare's rate limiter gets the reader's network address (an IPv6 one by its /64). The Worker never stores it.

## In the bucket (R2)

The body of every kept Version, in private objects that only the Worker reads. With `bodyCache` on, copies also sit in Cloudflare's cache behind the same checks.

An expired Share answers 404 at once. Its bodies are deleted by the hourly cleanup, which retries what fails, so there is no guaranteed deadline. A `staging` Instance has no cleanup.

## In the Worker's settings

The Author's email and the Allowlist, readable by anyone with access to the Cloudflare account.

## At Cloudflare

- **Sign-in.** Access logs each one (who, when, from where), and its cookies carry the person's email. An identity provider you add, such as Google, sees them too.
- **Workers Logs.** Setup leaves per-request invocation logs and traces off, so only the Worker's errors are kept, 3 days on Workers Free and 7 days on Workers Paid. The record of an unexpected error can hold the request's address, a ticket, a token or a sign-in cookie. After one you cannot explain, revoke the token it names.
- **D1 Time Travel** can bring back every row of the last 7 days on Workers Free, or 30 on Paid, erased ones included. After a restore, [erase them again](operator.md#recovery).
- **Network logs**, under Cloudflare's own policy and your plan.

## On a Publisher's machine

The CLI keeps its tokens in `~/.config/htmlgate/credentials`, readable only by that user. Each request names the CLI, Node and system versions, and the coding agent running it, when it detects one.

## What people can ask for

- **A copy:** `htmlgate list`, and `GET /api/shares/:slug/versions/:n` with a `full` token.
- **To be taken off:** remove them from the Allowlist and run setup, and from the recipients of each Restricted Share. They lose access on their next request.
- **Erasure:** the Author erases a Share from its page, or by its link on the home page even after deleting it. Its record, Versions and views go at once, and its bodies right after or at the next hourly cleanup.
