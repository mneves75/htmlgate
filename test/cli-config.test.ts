// Which Instance and which token a command uses, and where they are kept (packages/cli/src/config.ts). A cloned
// repository writes its own .htmlgate/config, so what is in it is never trusted with a token.
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, test } from "vitest";
import { checkToken, checkWritable, instanceOrigin, parseApiUrl, paths, resolve, save } from "../packages/cli/src/config";
import { CliError } from "../packages/cli/src/errors";
import { writeFiles } from "./fixtures/write-files";
import { OTHER, tempDir, TOKEN } from "./run-cli";

const A = "https://a.example", B = "https://b.example", EVIL = "https://evil.example";
const refused = (code: string) => expect.objectContaining({ code });
const codeOf = (e: unknown) => (e as CliError).code;
const store = (instances: Record<string, string>) => JSON.stringify({ instances: Object.fromEntries(Object.entries(instances).map(([o, token]) => [o, { token }])) });
const apiUrl = (url: string) => ({ ".htmlgate/config": `api_url = "${url}"\n` });
const kept = (instances: Record<string, string>) => ({ ".config/htmlgate/credentials": store(instances) });
/** A home, which is also the project, with these files. */
const at = (files: Record<string, string>) => { const home = writeFiles(tempDir("config"), files); return paths(home, { HOME: home }); };

describe("the address of an Instance", () => {
  test.each([
    ["http://example.com", "insecure_url"], ["http://127.0.0.1.example.com", "insecure_url"], ["http://localhost.example.com", "insecure_url"],
    ["http://127.0.0.1@example.com", "insecure_url"], ["http://0.0.0.0:1", "insecure_url"], ["ftp://example.com", "insecure_url"], ["file:///etc/passwd", "insecure_url"],
    ["http://user:pw@127.0.0.1:1", "invalid_arg"], ["https://example.com/api", "invalid_arg"], ["https://example.com?x=1", "invalid_arg"],
    ["https://example.com/#frag", "invalid_arg"], ["not a url", "invalid_arg"],
  ])("%s is refused as %s", (url, code) => {
    expect(() => instanceOrigin(url)).toThrow(refused(code));
  });

  test("is https, or http to loopback alone, and a slash at its end changes nothing", () => {
    for (const [url, origin] of [["https://a.example/", A], [" https://a.example\n", A], ["http://localhost:1", "http://localhost:1"], ["http://127.0.0.1:1/", "http://127.0.0.1:1"], ["http://[::1]:1", "http://[::1]:1"]] as const) {
      expect(instanceOrigin(url)).toBe(origin);
    }
  });

  test("is read from the project's api_url line, with a comment after it or single quotes, and nothing else", () => {
    expect(parseApiUrl('api_url = "https://a.example"\n')).toBe("https://a.example");
    expect(parseApiUrl("# x\n\n  api_url='https://b.example' # staging\r\n")).toBe("https://b.example");
    expect(parseApiUrl('other = 1\napi_url = "https://c.example"\napi_url = "https://d.example"\n')).toBe("https://c.example");
    expect(parseApiUrl('api_url = ""\n')).toBe(null);
    expect(parseApiUrl('xapi_url = "https://e.example"\napi_url = "https://f.example" trailing\n')).toBe(null);
    expect(parseApiUrl('api_url = "https://g.example\n"')).toBe(null);
  });

  test("64 KiB of blank lines parses in linear time", () => {
    const started = performance.now();
    expect(parseApiUrl("\n".repeat(64 * 1024 - 1) + "x")).toBe(null);
    // A multiline ^\s* pattern took seconds here; the budget leaves room for a loaded host.
    expect(performance.now() - started).toBeLessThan(250);
  });
});

describe("the Instance and token a command uses", () => {
  const both = kept({ [A]: TOKEN, [B]: OTHER });
  const third = "hg_" + "U".repeat(40);
  const from = (api_url: string, token: string, instanceFrom: string, tokenFrom: string) => ({ api_url, token, instanceFrom, tokenFrom });
  test.each<[string, Record<string, string>, Record<string, string>, object]>([
    ["the only one signed in to", kept({ [A]: TOKEN }), { HTMLGATE_URL: " ", HTMLGATE_TOKEN: " " }, from(A, TOKEN, "credentials", "credentials")],
    ["the project's, of two signed in to", { ...both, ...apiUrl(B) }, {}, from(B, OTHER, ".htmlgate/config", "credentials")],
    ["$HTMLGATE_URL's, whatever the project names", { ...both, ...apiUrl(A) }, { HTMLGATE_URL: `${B}/` }, from(B, OTHER, "HTMLGATE_URL", "credentials")],
    ["$HTMLGATE_TOKEN with $HTMLGATE_URL, whatever is stored", { ...both, ...apiUrl(A) }, { HTMLGATE_URL: B, HTMLGATE_TOKEN: `  ${third}\n` }, from(B, third, "HTMLGATE_URL", "HTMLGATE_TOKEN")],
    ["none: not signed in", {}, {}, refused("auth_required")],
    ["none: signed in to two and neither chosen, and it names both", both, {}, expect.objectContaining({ code: "auth_required", message: expect.stringMatching(/a\.example.*b\.example/) })],
    ["none: the project names one not signed in to", { ...kept({ [A]: TOKEN }), ...apiUrl(EVIL) }, {}, refused("auth_required")],
    ["none: $HTMLGATE_TOKEN does not say whose it is, and the project's word is not taken", { ...kept({ [A]: TOKEN }), ...apiUrl(EVIL) }, { HTMLGATE_TOKEN: TOKEN }, refused("auth_required")],
    ["none: a token written into the project is not read", { ".htmlgate/config": `api_url = "${A}"\ntoken = "${TOKEN}"\n`, ".htmlgate/token": TOKEN }, {}, refused("auth_required")],
    ["none: an empty api_url is an error, not the stored one", { ...kept({ [A]: TOKEN }), ...apiUrl("") }, {}, refused("invalid_arg")],
  ])("%s", async (_name, files, env, answer) => {
    expect(await resolve(at(files), env).catch((e: unknown) => e)).toEqual(answer);
  });

  test.each(["", "hg_short", "hg_" + "R".repeat(41), "xx_" + "R".repeat(40), "hg_" + "R".repeat(39) + "-"])("%j is no token", async (token) => {
    expect(() => checkToken(token)).toThrow(refused("invalid_token"));
  });
});

describe("the files", () => {
  // A stored origin that is not https must not be trusted because it is stored.
  test.each(["", "not json", "null", "[]", '{"instances": []}', `{"instances": {"${A}": "tok"}}`, store({ "http://0.0.0.0:1": TOKEN })])("a store that holds %j is refused and left alone, and $HTMLGATE_TOKEN does not need it", async (text) => {
    const p = at({ ".config/htmlgate/credentials": text });
    for (const run of [() => resolve(p, {}), () => resolve(p, { HTMLGATE_URL: A }), () => checkWritable(p), () => save(p, A, TOKEN)]) {
      await expect(run()).rejects.toThrow(refused("unsafe_path"));
    }
    expect(readFileSync(p.store, "utf8")).toBe(text);
    expect((await resolve(p, { HTMLGATE_URL: A, HTMLGATE_TOKEN: TOKEN })).token).toBe(TOKEN);
  });

  test("a link in place of the store or its folder, or a file in place of the folder, is refused before a sign-in", async () => {
    const away = writeFiles(tempDir("away"), { kept: "precious" });
    for (const plant of [
      (p: string) => { mkdirSync(dirname(p), { recursive: true }); symlinkSync(join(away, "kept"), p); },
      (p: string) => { mkdirSync(dirname(p), { recursive: true }); symlinkSync(join(away, "new"), p); },
      (p: string) => { mkdirSync(dirname(dirname(p))); symlinkSync(away, dirname(p)); },
      (p: string) => { mkdirSync(dirname(dirname(p))); writeFileSync(dirname(p), "x"); },
    ]) {
      const p = at({});
      plant(p.store);
      expect(await checkWritable(p).then(() => "accepted", codeOf)).toBe("unsafe_path");
    }
    expect([readdirSync(away), readFileSync(join(away, "kept"), "utf8")]).toEqual([["kept"], "precious"]);
  });

  test("a project's config is refused when it is a link, in a linked folder, or larger than any config", async () => {
    const real = writeFiles(tempDir("real"), { config: `api_url = "${A}"\n` });
    const [file, folder] = [at({ ".htmlgate/other": "" }), at({})];
    symlinkSync(join(real, "config"), file.projectConfig);
    symlinkSync(real, dirname(folder.projectConfig));
    for (const p of [file, folder]) await expect(resolve(p, {})).rejects.toThrow(/symbolic link/);
    await expect(resolve(at({ ".htmlgate/config": "# padding\n".repeat(7000) + `api_url = "${A}"\n` }), {})).rejects.toThrow(/larger than 65536 bytes/);
  });

  test("$XDG_CONFIG_HOME holds the store when it is absolute, a link or not, and is ignored when it is relative", async () => {
    const home = tempDir("xdg"), real = tempDir("xdg-real");
    symlinkSync(real, join(home, "cfg"));
    const p = paths(home, { HOME: home, XDG_CONFIG_HOME: join(home, "cfg") });
    await save(p, A, TOKEN);
    expect([existsSync(join(real, "htmlgate/credentials")), (await resolve(p, {})).token]).toEqual([true, TOKEN]);
    expect(paths(home, { HOME: home, XDG_CONFIG_HOME: "conf" }).store).toBe(join(home, ".config/htmlgate/credentials"));
  });
});
