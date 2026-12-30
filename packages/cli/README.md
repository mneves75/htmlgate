# htmlgate CLI

Publishes an HTML page, or a whole static site, to your own [htmlgate](https://github.com/mneves75/htmlgate) Instance and gives you its URL. No runtime dependencies.

## Install

With Homebrew, on macOS or Linux. This repository is its own tap, and the formula installs the tagged source from it:

```sh
brew tap mneves75/htmlgate https://github.com/mneves75/htmlgate.git
brew install mneves75/htmlgate/htmlgate
```

Without Homebrew, link it from a checkout, which has to stay, with Node 26: `cd packages/cli && npm link`. There is nothing to build. It needs an Instance of version 0.8.0 or later. Do not install both the Homebrew and npm versions; `npm uninstall -g @htmlgate/cli` removes the second.

## Sign in

Create a token on your Instance's `/tokens` page, then:

```sh
htmlgate login https://html.example.com    # asks for the token without showing it, or --token-stdin
htmlgate status                            # which Instance and token; exits 0 when the Instance accepts it
```

Tokens are kept in `~/.config/htmlgate/credentials` (or under `$XDG_CONFIG_HOME`), one per Instance, readable only by you and never in a project. `htmlgate logout` forgets one here; `htmlgate tokens revoke <id>` ends it.

With several Instances, a project names its own in `.htmlgate/config`, which you may commit: `api_url = "https://html.example.com"`. In CI, set `HTMLGATE_URL` and `HTMLGATE_TOKEN` instead of signing in. A token goes only to the Instance it was stored for, or to `$HTMLGATE_URL` when it comes from the environment, so a cloned repository cannot send yours anywhere.

## Use

`htmlgate --help` lists every command and flag.

```sh
htmlgate publish page.html --title "My page"
htmlgate publish ./dist --title "My site"               # a folder with index.html; or a .zip
htmlgate publish report.html --key nightly              # the same URL every time: creates it once, then adds Versions
htmlgate publish page.html --slug <slug> --expires 7d   # a new Version of that Share
htmlgate settings <slug> --visibility restricted --email reader@example.org
htmlgate public <slug>                                  # opens every kept Version to anyone with the link
htmlgate gate <slug>
```

- **A new Version keeps its Share's audience**, whichever of `--key`, `--slug`, `--upsert` or `update --file` added it. Check who can open the Share first: `htmlgate settings <slug>`.
- **`--key` finds the Share by a name, atomically.** `--upsert` finds it by its `--metadata`, in a separate request: two publishers at once can create two Shares.
- **`--if-match "<slug>-v<n>"`** publishes only if the Share is still at that Version.
- **`--expires`** takes `7d`, `12h`, `never`, a date (through the end of that day where you are) or a date and time with its zone. It then stays through later publishes. Without it, the Instance's default counts from each publish.
- **`--metadata k=v`**, repeated for each tag, replaces every tag the Share had.
- **A folder** is sent file by file, only what changed. Names that start with `.` are left out, and a symbolic link in it refuses the publish. `htmlgate diff <slug> 1 2` compares two Versions published from folders.
- **It warns, and still publishes,** when a page asks for something a Share cannot give: an address that starts with `/`, a file that is not there, or cookies and `localStorage`. The JSON answer also says when a page has scripts, which the CLI does not run.
- **`htmlgate tokens attenuate`** turns an `hgcap1d` token into a narrower one, offline: the one you signed in with, or with `--token -` the one on stdin. That output is the only place the CLI prints a token.

Output is text, or JSON with `--output json` and whenever a coding agent runs it. Results go to stdout and errors to stderr, in JSON as `{"error": {"code", "message", "hint"?, "details"?}}`.

| Exit | Meaning |
|---|---|
| 0 | Done |
| 1 | An unexpected error |
| 2 | Not signed in, or the token was refused |
| 3 | The token may not do this |
| 4 | No such Share, Version, token or file |
| 5 | A rate or storage limit |
| 6 | Too large |
| 7 | Something you passed is wrong: arguments, the file, the site, or a config or credentials file |
| 8 | The network or the Instance failed, redirected, or did not answer like htmlgate |
| 9 | The Share changed since the Version in `--if-match` |
| 130 | Cancelled at the token prompt |

## Safety

- It talks only https (plain http only to this machine), follows no redirect, and gives each request 30 seconds.
- It opens files only by their real path. A symbolic link anywhere on the path is refused, so a repository cannot plant `page.html` pointing at a secret. On macOS and Linux nothing can swap a link in while it opens; on other systems a program running at the same moment could.
- Text from a server prints without control characters, and cannot start a new line or column.

MIT, in [LICENSE](LICENSE).
