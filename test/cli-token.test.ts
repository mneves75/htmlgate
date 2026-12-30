// Signing in and out, as a process: what the Instance is sent, what stays on disk, and that no token is ever printed.
import { execFile, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { writeFiles } from "./fixtures/write-files";
import { answerJson, CLI, emptyInstance, OTHER, runCli, standIn, tempDir, TOKEN } from "./run-cli";

const store = (home: string) => join(home, ".config/htmlgate/credentials");
const stored = (home: string) => JSON.parse(readFileSync(store(home), "utf8")).instances;
const run = (home: string, args: string[], env: Record<string, string> = {}, input = TOKEN) => runCli(home, { HOME: home, ...env }, args, { input });
const login = (home: string, url: string, token = TOKEN) => run(home, ["login", url, "--token-stdin"], {}, token);

test("login sends the token to the Instance named and to no other, and keeps it 0600 in a 0700 folder under any umask", async () => {
  const s = await emptyInstance();
  const home = writeFiles(tempDir("login"), { ".config/htmlgate/credentials": JSON.stringify({ instances: { "https://other.example": { token: OTHER } } }) });
  chmodSync(dirname(store(home)), 0o755);
  chmodSync(store(home), 0o644);
  const r = await runCli(home, { HOME: home }, ["login", `${s.url}/`, "--token-stdin"], { input: `${TOKEN}\n`, umask0: true });
  expect([r.code, r.stderr]).toEqual([0, ""]);
  expect(s.hits.map((h) => [h.url, h.headers.authorization])).toEqual([["/api/shares?sortBy=updated_at&pageSize=1", `Bearer ${TOKEN}`]]);
  expect([statSync(store(home)).mode & 0o777, statSync(dirname(store(home))).mode & 0o777]).toEqual([0o600, 0o700]);
  // Nothing beside the store, and nothing in the project.
  expect([readdirSync(home), readdirSync(dirname(store(home)))]).toEqual([[".config"], ["credentials"]]);
  expect(stored(home)).toEqual({ "https://other.example": { token: OTHER }, [s.url]: { token: TOKEN } });
});

test("login keeps nothing when the Instance refuses the token, or what answers is no Instance", async () => {
  await Promise.all(([
    [2, (_req, res) => answerJson(res, 401, { error: { code: "unauthorized", message: "no" } })],
    [8, (_req, res) => answerJson(res, 200, { hello: "world" })],
    [8, (_req, res) => res.writeHead(200, { "content-type": "text/html" }).end("<html>sign in</html>")],
    [8, (_req, res) => res.writeHead(302, { location: "https://team.cloudflareaccess.com/" }).end()],
  ] as [number, Parameters<typeof standIn>[0]][]).map(async ([code, answer]) => {
    const home = tempDir("refused");
    expect((await login(home, (await standIn(answer)).url)).code).toBe(code);
    expect(readdirSync(home)).toEqual([]);
  }));
});

// A cloned repository names an Instance of its own.
test("login takes the environment's token only for the Instance named beside it, and never asks the project where to go", async () => {
  const [mine, other] = [await emptyInstance(), await emptyInstance()];
  const home = writeFiles(tempDir("env"), { ".htmlgate/config": `api_url = "${other.url}"\n` });
  const refusals: [string[], Record<string, string>, number][] = [
    [["login", other.url], { HTMLGATE_URL: mine.url, HTMLGATE_TOKEN: TOKEN }, 2],
    [["login", other.url], { HTMLGATE_TOKEN: TOKEN }, 2],
    [["login", other.url], { HTMLGATE_URL: " ", HTMLGATE_TOKEN: TOKEN }, 2],
    [["login", other.url], { HTMLGATE_URL: other.url, HTMLGATE_TOKEN: " " }, 2],
    [["login"], { HTMLGATE_TOKEN: TOKEN }, 7],
    [["login", "--token-stdin"], {}, 7],
  ];
  const results = await Promise.all(refusals.map(([args, env]) => run(home, args, env)));
  expect(results.map((r, i) => [refusals[i]![0], r.code])).toEqual(refusals.map(([args, , code]) => [args, code]));
  expect([other.hits.length, existsSync(store(home))]).toEqual([0, false]);
  expect((await run(home, ["login"], { HTMLGATE_URL: mine.url, HTMLGATE_TOKEN: TOKEN })).code).toBe(0);
  expect(stored(home)).toEqual({ [mine.url]: { token: TOKEN } });
});

test("login through a link is refused before the Instance is asked", async () => {
  const [s, home, away] = [await emptyInstance(), tempDir("link"), tempDir("away")];
  mkdirSync(dirname(store(home)), { recursive: true });
  symlinkSync(join(away, "new"), store(home));
  const r = await login(home, s.url);
  expect([r.code, r.err?.code, s.hits.length, readdirSync(away)]).toEqual([7, "unsafe_path", 0, []]);
});

test("two sign-ins at once are both kept; logout forgets the one named; status says which is used and why", async () => {
  const [a, b, home] = [await emptyInstance(), await emptyInstance(), tempDir("two")];
  expect((await Promise.all([login(home, a.url), login(home, b.url, OTHER)])).map((r) => r.code)).toEqual([0, 0]);
  expect(stored(home)).toEqual({ [a.url]: { token: TOKEN }, [b.url]: { token: OTHER } });
  expect((await run(home, ["logout"])).code).toBe(2);
  expect((await run(home, ["logout", "https://nowhere.example"])).out).toEqual({ removed: false, api_url: "https://nowhere.example" });
  expect((await run(home, ["logout", a.url])).out).toEqual({ removed: true, api_url: a.url });
  expect([stored(home), a.hits.length]).toEqual([{ [b.url]: { token: OTHER } }, 1]);
  const status = await runCli(tempDir("elsewhere"), { HOME: home }, ["status"]);
  expect(status.out).toEqual({ api_url: b.url, instance_from: "credentials", token_from: "credentials" });
  expect(b.hits.at(-1)!.headers.authorization).toBe(`Bearer ${OTHER}`);
});

test.each([".htmlgate/config", ".config/htmlgate/credentials"])("a FIFO in place of %s is refused, not waited on", async (file) => {
  const home = tempDir("fifo");
  mkdirSync(dirname(join(home, file)), { recursive: true });
  execFileSync("mkfifo", [join(home, file)]);
  const r = await runCli(home, { HOME: home }, ["status"], { timeout: 15_000 });
  expect([r.killed, r.code, r.err?.message]).toEqual([false, 7, expect.stringContaining("is not a regular file")]);
});

const prompt = `
import os, pty, sys, termios, time
mode, cli, node, home, url, tok = sys.argv[1:7]
pid, fd = pty.fork()
if pid == 0:
    os.chdir(home); os.execve(node, [node, cli, "login", url], {"PATH": os.environ["PATH"], "HOME": home})
# The CLI can print other messages before switching the terminal to raw mode.
out = b""
while b"Token: " not in out:
    chunk = os.read(fd, 4096)
    if not chunk: raise RuntimeError("CLI exited before prompting")
    out += chunk
while termios.tcgetattr(fd)[3] & (termios.ECHO | termios.ICANON):
    time.sleep(0.005)
os.write(fd, (tok + "\\r").encode() if mode == "ok" else tok[:8].encode() + b"\\x03")
while True:
    try: chunk = os.read(fd, 4096)
    except OSError: break
    if not chunk: break
    out += chunk
_, st = os.waitpid(pid, 0)
print(os.waitstatus_to_exitcode(st)); sys.stdout.write(out.decode(errors="replace"))
`;
test.each([["ok", "0"], ["cancel", "130"]])("a terminal gets a prompt that does not echo the token (%s): it is saved, or Ctrl-C saves nothing and exits 130", async (mode, code) => {
  const [s, home] = [await emptyInstance(), tempDir("tty")];
  const { stdout } = await promisify(execFile)("python3", ["-I", "-c", prompt, mode, CLI, process.execPath, home, s.url, TOKEN], { encoding: "utf8", timeout: 30_000 });
  const [exit, ...shown] = stdout.split("\n");
  expect(exit).toBe(code);
  expect(shown.join("\n")).not.toContain(TOKEN.slice(3, 12));
  expect(existsSync(store(home)) ? stored(home) : null).toEqual(mode === "ok" ? { [s.url]: { token: TOKEN } } : null);
});

test("no token is printed, whatever holds it, in JSON or in text", async () => {
  const echo = await standIn((req, res) => answerJson(res, 404, { error: { code: "not_found", message: `nothing at ${decodeURIComponent(req.url!)} ${TOKEN}`, details: { echo: TOKEN } } }));
  const titled = await standIn((_req, res) => answerJson(res, 200, { data: [{ slug: "Share0000001", title: TOKEN, url: "/s/1", public: false, updated_at: 1 }], pagination: { total: 1, total_pages: 1 } }));
  const home = writeFiles(tempDir("printed"), { "page.html": `<img src="/${TOKEN}.png">` });
  const runs: [string, string[]][] = [
    [echo.url, ["login", TOKEN]], [echo.url, [TOKEN]], [echo.url, ["publish", TOKEN]], [echo.url, ["publish", "page.html"]], [echo.url, ["url", TOKEN]],
    [echo.url, ["list", "--metadata", `k=${TOKEN}`]], [echo.url, ["tokens", "revoke", TOKEN]], [titled.url, ["list"]], [`https://${TOKEN}@example.com`, ["list"]],
  ];
  const printed = await Promise.all([true, false].flatMap((json) => runs.map(async ([url, args]) => {
    const r = await runCli(home, { HOME: home, HTMLGATE_URL: url, HTMLGATE_TOKEN: TOKEN }, args, { json });
    return r.stdout + r.stderr;
  })));
  expect(printed.every((text) => text.length > 0)).toBe(true);
  expect(printed.filter((text) => text.includes("TTTTTTTT"))).toEqual([]);
});
