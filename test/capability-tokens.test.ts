import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, test } from "vitest";
import { attenuateCapability, sealCapabilityPop } from "../packages/cli/src/capability";
import { AUTHOR } from "./instance";
import { asPerson, base, CLI, page } from "./helpers";

const runFile = promisify(execFile);
const tempDirs: string[] = [];

afterAll(() => {
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function runCli(args: string[], env: Record<string, string>, stdin?: string) {
  try {
    const running = runFile(process.execPath, [CLI, ...args], { env: { ...process.env, ...env }, encoding: "utf8" });
    if (stdin !== undefined) running.child.stdin?.end(stdin);
    const r = await running;
    return { code: 0, stdout: r.stdout, stderr: r.stderr };
  } catch (e: unknown) {
    const err = e as { code?: number; stdout?: string; stderr?: string };
    return { code: err.code ?? 1, stdout: err.stdout ?? "", stderr: err.stderr ?? "" };
  }
}

async function mintAttenuatableViaPage(params: Record<string, string> = {}) {
  const res = await fetch(`${base}/tokens`, await asPerson(AUTHOR, {
    method: "POST",
    headers: { origin: base, "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin" },
    body: new URLSearchParams({ name: "cap-" + Math.random().toString(36).slice(2, 7), attenuatable: "1", ...params }).toString(),
    redirect: "manual",
  }));
  const html = await res.text();
  const csp = res.headers.get("content-security-policy") ?? "";
  expect(res.status, html).toBe(200);
  // Zero-script invariant even when minting an Ed25519 capability token
  expect(csp).toContain("default-src 'none'");
  expect(html).not.toContain("<script");
  const tok = /<code id="new-token">(hgcap1d\.[^<]+)<\/code>/.exec(html)?.[1];
  expect(tok, html).toBeTruthy();
  const id = (JSON.parse(Buffer.from(tok!.slice("hgcap1d.".length), "base64url").toString("utf8")) as { id: string }).id;
  return { token: tok!, id };
}

describe("offline-attenuatable Ed25519 capability tokens on real workerd + CLI", () => {
  test("bad scope on POST /tokens stays zero-script and returns 400", async () => {
    const res = await fetch(`${base}/tokens`, await asPerson(AUTHOR, {
      method: "POST",
      headers: { origin: base, "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin" },
      body: new URLSearchParams({ name: "bad-slug-pin", role: "slug_writer", share_slug: "not-12-chars" }).toString(),
      redirect: "manual",
    }));
    expect(res.status).toBe(400);
    expect(await res.text()).not.toContain("<script");
  });

  test("raw hgcap1d is refused over HTTP, while hgcap1p PoP and attenuated hgcap1b/hgcap1d chains work end-to-end", async () => {
    const { token: rootCap, id: rootId } = await mintAttenuatableViaPage();

    // 1. Raw delegatable key must be rejected directly with explicit refusal message
    const rawWire = await fetch(`${base}/api/shares`, { headers: { authorization: `Bearer ${rootCap}` } });
    expect(rawWire.status).toBe(401);
    const rawBody = (await rawWire.json()) as { error?: { message?: string } };
    expect(rawBody.error?.message).toContain("Refusing raw delegatable capability key");

    // 2. Bad PoP signature must fail 401 and MUST NOT bump last_used_at
    const validPop = await sealCapabilityPop(rootCap, "GET", "/api/shares");
    const popParts = validPop.split(".");
    const tamperedSig = Buffer.from(popParts[4]!, "base64url");
    tamperedSig[0] = (tamperedSig[0]! ^ 0xff) & 0xff;
    const forgedPop = [...popParts.slice(0, 4), tamperedSig.toString("base64url")].join(".");
    expect((await fetch(`${base}/api/shares`, { headers: { authorization: `Bearer ${forgedPop}` } })).status).toBe(401);
    const uiTokens = (await (await fetch(`${base}/ui/api/tokens`, await asPerson(AUTHOR))).json()) as { tokens: { id: string; last_used_at: number | null; attenuatable: boolean }[] };
    expect(uiTokens.tokens.find((t) => t.id === rootId)?.last_used_at).toBeNull();
    // Cross-endpoint PoP replay (/api/shares PoP used on /api/tokens) must also fail 401
    expect((await fetch(`${base}/api/tokens`, { headers: { authorization: `Bearer ${validPop}` } })).status).toBe(401);
    const tokensPop = await sealCapabilityPop(rootCap, "GET", "/api/tokens");
    const listBefore = (await (await fetch(`${base}/api/tokens`, { headers: { authorization: `Bearer ${tokensPop}` } })).json()) as { data: { id: string; last_used_at: number | null; attenuatable: boolean }[] };
    const rootEntry = listBefore.data.find((t) => t.id === rootId);
    expect(rootEntry?.attenuatable).toBe(true);

    // 3. Root PoP publishes a Share
    const s1Res = await fetch(`${base}/api/shares`, {
      method: "POST",
      headers: { authorization: `Bearer ${await sealCapabilityPop(rootCap, "POST", "/api/shares")}`, "content-type": "application/json" },
      body: JSON.stringify({ html: page("cap s1"), title: "Cap S1" }),
    });
    expect(s1Res.status).toBe(201);
    const s1 = ((await s1Res.json()) as { slug: string }).slug;

    // 4. Offline CLI attenuation: root (full) -> pub (publisher) -> sw (slug_writer on s1, --bearer sealed)
    const dir = mkdtempSync(join(tmpdir(), "htmlgate-cap-cli-"));
    tempDirs.push(dir);
    const env = { HOME: dir, XDG_CONFIG_HOME: join(dir, ".xdg"), HTMLGATE_URL: base, FORCE_AGENT_MODE: "1" };

    const hop1Res = await runCli(["tokens", "attenuate", "--token", "-", "--role", "publisher", "--expires", "7d"], env, rootCap);
    expect(hop1Res.code, hop1Res.stderr).toBe(0);
    const hop1 = JSON.parse(hop1Res.stdout) as { token: string; kind: string };
    expect(hop1.kind).toBe("delegatable");
    expect(hop1.token).toMatch(/^hgcap1d\./);
    const inArgs = await runCli(["tokens", "attenuate", "--token", rootCap, "--role", "publisher"], env, rootCap);
    expect([inArgs.code, inArgs.stdout], "a token in the arguments, which other programs can read").toEqual([7, ""]);

    const hop2Res = await runCli(["token", "attenuate", "--token", "-", "--role", "slug_writer", "--slug", s1, "--expires", "1h", "--bearer"], env, hop1.token);
    expect(hop2Res.code, hop2Res.stderr).toBe(0);
    const hop2 = JSON.parse(hop2Res.stdout) as { token: string; kind: string };
    expect(hop2.kind).toBe("bearer");
    expect(hop2.token).toMatch(/^hgcap1b\./);

    // Sealed bearer updates s1 via real CLI, and fails 403/404 when exceeding attenuated scope
    const hop2Env = { ...env, HTMLGATE_TOKEN: hop2.token };
    const cliUpdate = await runCli(["update", s1, "--title", "Attenuated CLI title"], hop2Env);
    expect(cliUpdate.code, cliUpdate.stderr).toBe(0);

    const cliList = await runCli(["list"], hop2Env);
    expect(cliList.code, cliList.stderr).toBe(0);
    const listed = JSON.parse(cliList.stdout) as { slug: string; title: string }[];
    expect(listed.map((d) => [d.slug, d.title])).toEqual([[s1, "Attenuated CLI title"]]);

    // CLI redacts capability credentials on error/output
    const badCli = await runCli(["tokens", "revoke", hop2.token], { ...env, HTMLGATE_TOKEN: hop2.token });
    expect(badCli.stdout + badCli.stderr).not.toContain(hop2.token);
    expect(badCli.stdout + badCli.stderr).toContain("hgcap1…");

    // 5. Security invariants against forged/truncated/widened chains on real workerd:
    // 5a. Truncation attack: drop hop2 link from hop2 sealed token while keeping terminal seal -> leaf key mismatch -> 401
    const [, , chain, seal] = hop2.token.split(".");
    const links = JSON.parse(Buffer.from(chain!, "base64url").toString("utf8")) as unknown[];
    const truncated = `hgcap1b.${rootId}.${Buffer.from(JSON.stringify(links.slice(0, 1))).toString("base64url")}.${seal}`;
    expect((await fetch(`${base}/api/shares/${s1}`, { headers: { authorization: `Bearer ${truncated}` } })).status).toBe(401);

    // 5b. Chain widening attempt: try deriving wider role / longer expiry / allowPublicWrite from hop1 -> 401
    const widenedRole = await attenuateCapability(hop1.token, { role: "full", bearer: true });
    expect((await fetch(`${base}/api/shares/${s1}`, { headers: { authorization: `Bearer ${widenedRole}` } })).status).toBe(401);
    const widenedExp = await attenuateCapability(hop1.token, { exp: Date.now() + 30 * 86_400_000, bearer: true });
    expect((await fetch(`${base}/api/shares/${s1}`, { headers: { authorization: `Bearer ${widenedExp}` } })).status).toBe(401);
    const widenedPub = await attenuateCapability(hop1.token, { allowPublicWrite: true, bearer: true });
    expect((await fetch(`${base}/api/shares/${s1}`, { headers: { authorization: `Bearer ${widenedPub}` } })).status).toBe(401);

    // Chain with forged Ed25519 link signature signed at the leaf by an attacker's own keypair -> 401
    const attackerKp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const attackerJwk = (await crypto.subtle.exportKey("jwk", attackerKp.privateKey)) as JsonWebKey;
    const forgedLinkD = Buffer.from(JSON.stringify({ pk: attackerJwk.x, role: "slug_writer", slug: s1 }), "utf8").toString("base64url");
    const forgedLinkS = Buffer.alloc(64, 7).toString("base64url");
    const forgedChainB64 = Buffer.from(JSON.stringify([{ d: forgedLinkD, s: forgedLinkS }]), "utf8").toString("base64url");
    const forgedLeafSig = Buffer.from(
      await crypto.subtle.sign({ name: "Ed25519" }, attackerKp.privateKey, new TextEncoder().encode(`htmlgate-bearer-v1\n${rootId}\n${forgedChainB64}`)),
    ).toString("base64url");
    const forgedChain = `hgcap1b.${rootId}.${forgedChainB64}.${forgedLeafSig}`;
    expect((await fetch(`${base}/api/shares/${s1}`, { headers: { authorization: `Bearer ${forgedChain}` } })).status).toBe(401);

    // 5c. Out-of-scope write attempt with sealed hop2 slug_writer: POST /api/shares -> 403; DELETE s1 -> 403
    expect((await fetch(`${base}/api/shares`, {
      method: "POST",
      headers: { authorization: `Bearer ${hop2.token}`, "content-type": "application/json" },
      body: JSON.stringify({ html: page("no"), title: "No" }),
    })).status).toBe(403);
    expect((await fetch(`${base}/api/shares/${s1}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${hop2.token}` },
    })).status).toBe(403);

    // 5d. Monotonic ownerTokenOnly: publisher -> slug_writer cannot target another token's Share (404)
    const otherRoot = await mintAttenuatableViaPage();
    const otherRes = await fetch(`${base}/api/shares`, {
      method: "POST",
      headers: { authorization: `Bearer ${await sealCapabilityPop(otherRoot.token, "POST", "/api/shares")}`, "content-type": "application/json" },
      body: JSON.stringify({ html: page("other owner"), title: "Other" }),
    });
    expect(otherRes.status).toBe(201);
    const sOther = ((await otherRes.json()) as { slug: string }).slug;
    const pubToOtherSw = await attenuateCapability(hop1.token, { role: "slug_writer", slug: sOther, bearer: true });
    expect((await fetch(`${base}/api/shares/${sOther}`, { headers: { authorization: `Bearer ${pubToOtherSw}` } })).status).toBe(404);
    expect((await fetch(`${base}/api/shares/${sOther}`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${pubToOtherSw}`, "content-type": "application/json" },
      body: JSON.stringify({ title: "hijacked via pub->sw" }),
    })).status).toBe(404);
    const pubRoot = await mintAttenuatableViaPage({ role: "publisher" });
    const pubToSwRoot = await attenuateCapability(pubRoot.token, { role: "slug_writer", slug: s1, bearer: true });
    expect((await fetch(`${base}/api/shares/${s1}`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${pubToSwRoot}`, "content-type": "application/json" },
      body: JSON.stringify({ title: "hijacked via root-pub->sw" }),
    })).status).toBe(404);

    // 6. Instant D1 root revocation kills ALL attenuated descendants immediately
    const revRes = await fetch(`${base}/tokens/${rootId}/revoke`, await asPerson(AUTHOR, {
      method: "POST",
      headers: { origin: base, "sec-fetch-site": "same-origin" },
      redirect: "manual",
    }));
    expect(revRes.status).toBe(303);
    expect((await fetch(`${base}/api/shares/${s1}`, { headers: { authorization: `Bearer ${hop2.token}` } })).status).toBe(401);
    expect((await fetch(`${base}/api/shares/${s1}`, { headers: { authorization: `Bearer ${await sealCapabilityPop(hop1.token, "GET", `/api/shares/${s1}`)}` } })).status).toBe(401);
  });
});
