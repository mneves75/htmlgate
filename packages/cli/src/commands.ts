// What the CLI accepts. `pnpm run lint` checks every command in the documents and on the landing against it.
import type { ParseArgsConfig } from "node:util";

export const PUBLIC_SCOPE = "Making a Share public opens every retained Version and every later Version while it stays public. To share only the current content, publish it as a new Share.";

export const help = (version: string) => `htmlgate ${version}: publish HTML to your htmlgate Instance and get a URL.

Usage:
  htmlgate login <instance-url> [--token-stdin]
  htmlgate logout [<instance-url>]
  htmlgate status
  htmlgate publish <page.html | site.zip | folder> [--title <t>] [--description <d>] [--metadata k=v]...
                   [--upsert | --slug <slug> | --key <key>] [--if-match <v>] [--zip] [--provenance <json>]
                   [--expires <30d|12h|YYYY-MM-DD|never>]
  htmlgate update <slug> [--file <f>] [--title <t>] [--description <d>] [--metadata k=v]... [--clear-metadata]
                  [--if-match <v>] [--zip] [--provenance <json>] [--expires <when>]
  htmlgate clone <slug> [--version <n>] [--title <t>] [--description <d>] [--metadata k=v]...
                 [--provenance <json>] [--expires <when>]
  htmlgate diff <slug> <from-version> <to-version>
  htmlgate list [--metadata k=v]... [--public | --gated] [-n <count>]
  htmlgate url <slug>
  htmlgate delete <slug>
  htmlgate public <slug>
  htmlgate gate <slug>
  htmlgate settings <slug> [--visibility private|public|restricted|gated]
                   [--metadata k=v ... | --clear-metadata] [--email <address> ... | --clear-emails]
  htmlgate versions <slug>
  htmlgate tokens list
  htmlgate tokens revoke <id>
  htmlgate tokens attenuate [--token <tok>] [--role full|publisher|slug_writer] [--slug <slug>]
                            [--expires <7d|12h|YYYY-MM-DD>] [--max-expiry-days <n>] [--allow-public-write] [--bearer]

${PUBLIC_SCOPE}

Global options: --output text|json, --help, --version
Sign-in: \`htmlgate login\`, or $HTMLGATE_URL with $HTMLGATE_TOKEN. Exit codes: 2 auth, 3 forbidden,
4 not found, 5 limit, 6 too large, 7 bad arguments, 8 network or server, 9 changed since --if-match.
`;

export const GLOBAL = {
  output: { type: "string" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
} as const satisfies ParseArgsConfig["options"];

const TOKEN_OPTIONS = {
  token: { type: "string" },
  role: { type: "string" },
  slug: { type: "string" },
  expires: { type: "string" },
  "max-expiry-days": { type: "string" },
  "allow-public-write": { type: "boolean" },
  bearer: { type: "boolean" },
} as const satisfies ParseArgsConfig["options"];

export const OPTIONS = {
  login: { "token-stdin": { type: "boolean" } },
  logout: {},
  status: {},
  publish: { title: { type: "string" }, description: { type: "string" }, metadata: { type: "string", multiple: true }, upsert: { type: "boolean" }, slug: { type: "string" }, key: { type: "string" }, "if-match": { type: "string" }, zip: { type: "boolean" }, provenance: { type: "string" }, expires: { type: "string" } },
  update: { file: { type: "string" }, title: { type: "string" }, description: { type: "string" }, metadata: { type: "string", multiple: true }, "clear-metadata": { type: "boolean" }, "if-match": { type: "string" }, zip: { type: "boolean" }, provenance: { type: "string" }, expires: { type: "string" } },
  clone: { version: { type: "string" }, title: { type: "string" }, description: { type: "string" }, metadata: { type: "string", multiple: true }, provenance: { type: "string" }, expires: { type: "string" } },
  diff: {},
  list: { metadata: { type: "string", multiple: true }, public: { type: "boolean" }, gated: { type: "boolean" }, limit: { type: "string", short: "n" } },
  settings: {
    visibility: { type: "string" },
    metadata: { type: "string", multiple: true }, "clear-metadata": { type: "boolean" },
    email: { type: "string", multiple: true }, "clear-emails": { type: "boolean" },
  },
  url: {}, delete: {}, public: {}, gate: {}, versions: {}, tokens: TOKEN_OPTIONS, token: TOKEN_OPTIONS,
} as const satisfies Record<string, ParseArgsConfig["options"]>;

type Command = keyof typeof OPTIONS;
export const isCommand = (s: string | undefined): s is Command => s !== undefined && Object.hasOwn(OPTIONS, s);
