import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { BodyCache } from "../src/index";
import { sha256Hex } from "../src/ids";
import type { CreateTokenScope } from "../src/store";
import { AUTHOR, PAGE, startInstance, stopAccess, VIEWER, type Instance } from "./reviewer-beta10-harness";

const languages = ["en", "pt-BR"] as const;
const instances = new Map<string, Instance>();

beforeAll(async () => {
  for (const language of languages) instances.set(language, await startInstance({ LANGUAGE: language }));
});

afterAll(async () => {
  for (const instance of instances.values()) instance.fake.sqlite.close();
  await stopAccess();
});

const purgeCounts = [0, 1, 99, 100, 101, 201];

test.each(purgeCounts)("BodyCache purges each of %i changed Share tags exactly once within the batch cap", async (count) => {
  const instance = instances.get("en")!;
  const slugs = Array.from({ length: count }, (_, i) => String(i).padStart(12, "0"));
  const calls: string[][] = [];
  const purge = async ({ tags }: { tags: string[] }) => {
    calls.push(tags);
    return { ok: true };
  };
  const cache = new BodyCache({ cache: { purge } } as unknown as ExecutionContext, instance.env);

  expect(await cache.purgeShare([...slugs, ...slugs.slice().reverse()])).toEqual({ ok: true });
  expect(calls).toHaveLength(Math.ceil(count / 100));
  expect(calls.every((tags) => tags.length > 0 && tags.length <= 100)).toBe(true);
  expect(calls.flat()).toEqual(slugs.map((slug) => `share-${slug}`));
});

test.each(["rejected", "thrown"])("a %s cache batch is reported and later batches still purge", async (failure) => {
  const instance = instances.get("en")!;
  const slugs = Array.from({ length: 201 }, (_, i) => String(i).padStart(12, "0"));
  const calls: string[][] = [];
  const purge = async ({ tags }: { tags: string[] }) => {
    calls.push(tags);
    if (calls.length !== 2) return { ok: true };
    if (failure === "thrown") throw new Error("Fixture purge failure");
    return { ok: false, errors: ["Fixture purge failure"] };
  };
  const cache = new BodyCache({ cache: { purge } } as unknown as ExecutionContext, instance.env);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    expect(await cache.purgeShare(slugs)).toMatchObject({ ok: false, errors: [expect.stringContaining("Fixture purge failure")] });
    expect(calls.flat()).toEqual(slugs.map((slug) => `share-${slug}`));
  } finally {
    log.mockRestore();
  }
});

const tokenCases = [
  { name: "full", scope: {}, restricted: false },
  { name: "publisher", scope: { role: "publisher" }, restricted: true },
  { name: "slug writer", scope: { role: "slug_writer" }, restricted: true },
  { name: "expiry", scope: { expiresAt: Date.UTC(2100, 0, 1) }, restricted: true },
  { name: "expiry ceiling", scope: { maxExpiryDays: 5 }, restricted: true },
  { name: "gated writes", scope: { allowPublicWrite: false }, restricted: true },
  { name: "explicit public writes", scope: { allowPublicWrite: true }, restricted: false },
] satisfies { name: string; scope: CreateTokenScope; restricted: boolean }[];

test.each(tokenCases)("the $name fixture preserves its scope through token creation and lookup", async ({ name, scope: input, restricted }) => {
  const instance = instances.get("en")!;
  const scope: CreateTokenScope = { ...input };
  if (scope.role === "slug_writer") {
    const share = await instance.api("POST", "/api/shares", { html: PAGE, title: "Token scope fixture" });
    expect(share.status).toBe(201);
    scope.shareSlug = share.json.slug as string;
  }
  const digest = await sha256Hex(`history-${name}`);
  const id = digest.slice(0, 12);
  const now = Date.now();
  expect(await instance.store.createToken(id, AUTHOR, name, digest, now, now, undefined, scope)).toBe(true);
  const row = instance.fake.sqlite.prepare("SELECT digest FROM tokens WHERE id = ?").get(id);
  expect(row?.digest).toBe(restricted ? `scoped:${digest}` : digest);
  expect(await instance.store.useToken(digest, now)).toMatchObject({
    id, name, role: scope.role ?? "full", share_slug: scope.shareSlug ?? null,
    expires_at: scope.expiresAt ?? null, max_expiry_days: scope.maxExpiryDays ?? null,
    allow_public_write: Number(scope.allowPublicWrite ?? (scope.role === "full" || scope.role === undefined)),
  });
});

const readerCases = languages.flatMap((language) => [false, true].map((isAuthor) => ({ language, isAuthor })));

test.each(readerCases)("$language management navigation is available to the correct role, Author=$isAuthor", async ({ language, isAuthor }) => {
  const instance = instances.get(language)!;
  const share = await instance.api("POST", "/api/shares", { html: PAGE, title: "Navigation fixture" });
  expect(share.status).toBe(201);
  const slug = share.json.slug as string;
  const settings = `/shares/${slug}/settings`;
  const person = isAuthor ? AUTHOR : VIEWER;

  for (const path of ["/", `/s/${slug}`]) {
    const page = await instance.call(path, { as: person });
    expect(page.status).toBe(200);
    const body = await page.text();
    expect(body).toContain(`<html lang="${language}">`);
    const target = path === "/" ? "main" : "share";
    expect(body.includes(`class="skip" href="#${target}"`)).toBe(true);
    expect(body.includes(`id="${target}"`)).toBe(true);
    expect(body.includes(`href="${settings}"`)).toBe(isAuthor);
    if (path === "/") expect(body.includes('href="/tokens"')).toBe(isAuthor);
  }

  const management = await instance.call(settings, { as: person });
  expect(management.status).toBe(isAuthor ? 200 : 404);
  expect(await management.text()).toContain(`<html lang="${language}">`);
});

test.each(languages)("the %s erase confirmation is script-free and does not submit automatically", async (language) => {
  const instance = instances.get(language)!;
  const share = await instance.api("POST", "/api/shares", { html: PAGE, title: "Erase confirmation fixture" });
  expect(share.status).toBe(201);
  const slug = share.json.slug as string;
  const response = await instance.call("/erase", {
    as: AUTHOR, method: "POST", headers: { Origin: instance.HOST }, body: new URLSearchParams({ share: slug }),
  });
  expect(response.status).toBe(200);
  const directives = response.headers.get("content-security-policy")?.split(";").map((part) => part.trim()) ?? [];
  expect(directives).toContain("default-src 'none'");
  for (const directive of directives.filter((part) => part.startsWith("script-src"))) {
    expect(directive).toMatch(/^script-src(?:-elem|-attr)? 'none'$/);
  }
  const body = await response.text();
  expect(body).toContain(`<html lang="${language}">`);
  expect(body).not.toContain("<script");
  expect(body).toContain('name="confirm" value="1"');
  expect((await instance.api("GET", `/api/shares/${slug}`)).status).toBe(200);
});
