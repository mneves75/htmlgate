# Changelog

All notable changes to htmlgate. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [0.10.1] - 2026-12-31

For the Operator's commands and the CLI from Homebrew. The Worker is that of 0.10.0 with another version number, so an Instance can stay as it is: `git pull` and `pnpm install` bring the commands.

### Changed

- **`pnpm run token revoke-all` also ends your own session with the Cloudflare team.** With that session, a lost device got in again without being asked who it is. Your other Access applications ask you to sign in again too, and Cloudflare can refuse that for a minute. When `authorEmail` is not the deployed Instance's Author, it stops before it ends anything. [The operator's guide](docs/operator.md#when-something-breaks) says what to secure before it, what someone else's lost device needs, and where to look afterwards.
- The CLI from Homebrew starts in about two thirds of the time and takes 28 MB less memory. Node keeps what it compiled, in `~/.cache/htmlgate`.

### Fixed

- **`pnpm run token revoke-all` left the tokens and the open tickets alive.** Cloudflare ends the sign-ins and answers with nothing, and the command took that for a failure and stopped there. Every release since 0.1.19 has that check. It ends all of them now, each even when another fails.
- `pnpm run storage:inventory` stopped with "R2 inventory is missing pagination metadata." It reads the whole bucket again.

## [0.10.0] - 2026-12-31

The same features with less than half the code. There is no migration.

### Before you update

- Setup refuses a setting it does not know. `bodyCache` is gone, so take it out of your settings file.
- The CLI needs an Instance of version 0.8.0 or later, so update the Instance first.
- `htmlgate publish --zip` is gone: give it the `.zip` itself. `tokens attenuate --token` takes only `-`, for stdin, because other programs can read arguments.
- `--expires 2027-01-15` now includes that day, where you are. It ended at 00:00 UTC, as the day began.
- The CLI exits 9, not 1, when a publish fails its `--if-match`, and 7, not 1, when the Instance refuses a file or cannot compare two versions.
- Load a page again that was open during the update. Its forms still have the addresses of the old version.

### Security and privacy

- **Cloudflare added its analytics script to Shares.** On a zone with Web Analytics turned on, every Share that people opened, gated ones too, loaded that script and ran it. Every answer now tells Cloudflare to leave the page as it is. On an older version, turn off automatic Web Analytics for the zone.
- A `full` token that may not change Public Shares could gate one, change it and make it public again. It can still gate or delete one, but not open it.
- A token form that was refused came back asking for a token that can do everything. It keeps what was chosen.
- Two CLI commands that found an abandoned credential lock could both take it, which undid a logout or lost a login.
- The CLI's warnings hide a token that stands in an address of the page.
- The development tools brought a version of ws with a known hole, GHSA-rx28-c24h-x234. It is replaced. No Instance ever ran it.

### Changed

- **A Share opens sooner.** The Worker reads the body from R2 while D1 decides who may see it. The optional cache of bodies is gone: it made the first open slower.
- **Home, Metrics and Tokens are complete pages.** What they show is in the address, so it can be reloaded, linked and printed, and it works without script. A first visit sends 42 to 48% fewer bytes. A later visit or a search can send up to 0.8 kB more, because the Worker now writes the rows.
- Nothing moves while a page loads, or on a search, a sort or a filter. A form that is refused comes back where it was, with what was typed, the reason on the screen and the same list beside it.
- On a Share's settings page, the answer to a save moves nothing and leaves the focus where it was. A press on Save or on × could do nothing while an address stood in its field, because the list was drawn again under the press. The first press counts now: Save takes along what is still in a field, stays under the finger, and brings you back to what is wrong.
- On Home, Metrics and Tokens, a press was lost when new rows arrived in the middle of it, so Next pressed quickly moved fewer pages. New rows now wait for the press to end.
- The Worker compresses its answers with Brotli, or gzip. A browser that kept a Public page gets it again only when it changed.
- The CLI sends pages and text files in gzip: a report of 30 kB goes up in 8 to 12 kB, depending on what it says. Older Instances get them as before.
- The CLI runs from its source, with nothing to build. Homebrew installs it from the release's tag, on Linux too. Without Homebrew, link it: `cd packages/cli && npm link`.
- `htmlgate.com` counts visits with its own script, with no cookie and no visitor id. Its films take half the bytes they took before where the browser plays AV1, and 29% fewer elsewhere.
- Some error messages have other words. Their status and `code` are the same.

### Added

- `publish` and `update` warn when a page asks for what a Share cannot give: an address that starts with `/`, a file that is not there, cookies or `localStorage`. Their JSON says in `unchecked` when a page has scripts, because nobody ran them.
- Boards can be sorted on a phone, and a revoke can be called off.
- `GET /api/onboard` says which version the Instance runs.
- `storageLimitGB` in the settings file says how much an Instance may store. It was always 5 GB.

### Fixed

- Settings: a form that was refused lost what was typed and, without script, did not say which address or tag was wrong, a save after a conflict said it was saved and sent nothing, a late save of the tags alone wrote over another session's, a long paste of recipients lost those over 100, and a suggested tag with a comma in it was saved as two.
- Settings: Save asks the Instance every time. With nothing changed on the page it said "Settings saved." without asking, even if another session had made the Share public since. Only another change of the settings is a conflict now: a new version published meanwhile used to count as one, and so did the same save sent twice, by a double click without JavaScript or after an answer got lost. A save that gets no answer says so, and no longer points at the values.
- Boards: a search missed a word whose accented letters were in the other case, a long name or tag broke a row on a phone, and the first Tab moved the page so that the next click missed.
- CLI: `clone --version` cloned nothing, a page that is not UTF-8 was published broken, and an ended token was listed as active.
- API: a token derived from one that is limited to a Share could write that Share and not read it, and a token with limits could learn that the Author already had a file.
- Operator: `smoke` failed on an Instance with a `contentDomain` and never opened the page of a Public site, and `storage:inventory` took an upload in progress, or a page erased while it ran, for an orphan.

### Removed

- The agent skill. In a blind test, all 6 agents that had it published a page whose chart did not draw, and all 3 without it noticed.
- `pnpm run build:cli`, `build:cli:aot`, `cli:formula`, `cli:install` and `test:oracles`, `storage:inventory --local`, the source archive in `Formula/`, `init.sh`, and the plans, audits and research notes.
- The routes under `/ui/api/`, which served only the Instance's own pages.

Older releases: [CHANGELOG at 0.9.1](https://github.com/mneves75/htmlgate/blob/v0.9.1/CHANGELOG.md).
