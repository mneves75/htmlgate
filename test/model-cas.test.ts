// Cas.tla against the real Store: one blob, a full and a publisher token, uploads paused at R2, resolve and commit as
// separate steps, and what missingBlobs tells each token after every step (formal/trace.ts).
import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import { conforms, type World } from "../formal/trace";
import { aPage, AUTHOR, due, full, gate, storeEnv } from "./model-world";

function casWorld(): World {
  const env = storeEnv();
  const { store, sqlite, objects, bucket } = env;
  sqlite.prepare("INSERT INTO tokens (id, author, name, digest, created_at, role) VALUES ('t2', ?, 'ci', 'd2', 0, 'publisher')").run(AUTHOR);
  const bytes = new TextEncoder().encode("<p>");
  const sha = createHash("sha256").update(bytes).digest("hex");
  const tokens = [full(), { ...full("t2"), role: "publisher" as const, ownerTokenOnly: true }];
  const slugs = ["ssssssssssssssssssssss", "pppppppppppppppppppppp"];
  const keys: string[] = ["", ""];
  const state = tokens.map(() => ({ put: null as null | { gate: ReturnType<typeof gate>; done: Promise<unknown> }, sent: false, index: null as string | null, live: false }));
  const put = bucket.put.bind(bucket);
  const remove = bucket.delete.bind(bucket);
  let putting: { token: number; gate: ReturnType<typeof gate> } | null = null;
  let taking: ReturnType<typeof gate> | null = null;
  let cron: { gate: ReturnType<typeof gate>; done: Promise<unknown> } | null = null;
  bucket.put = (async (key: string, value: Uint8Array) => {
    const { token, gate: held } = putting!;
    keys[token] = key;
    await held.pass();
    await put(key, value);
  }) as unknown as R2Bucket["put"];
  bucket.delete = (async (list: string | string[]) => {
    await remove(list);
    const held = taking;
    taking = null;
    await held?.pass();
  });
  const keyOf = (key: string | undefined) => (key === undefined ? 0 : keys.indexOf(key) + 1);

  const act: World["act"] = {
    Take: async () => {
      if (cron) return false;
      const held = (taking = gate());
      const done = store.emptyTrash();
      if (await Promise.race([held.arrived.then(() => true), done.then(() => false)])) cron = { gate: held, done };
      taking = null;
    },
    Drop: async () => {
      if (!cron) return false;
      cron.gate.open();
      await cron.done;
      cron = null;
    },
  };
  tokens.forEach((token, i) => {
    const t = state[i]!;
    const n = `(${i + 1})`;
    // Another's upload of the same file is no news for the publisher to have.
    const told = i === 1 ? "created" : "exists";
    act[`Begin${n}`] = async () => {
      if (t.sent) return false;
      t.sent = true;
      const held = gate();
      putting = { token: i, gate: held };
      const done = store.putBlob(AUTHOR, sha, bytes, 1 << 30, token);
      if (await Promise.race([held.arrived.then(() => true), done.then(() => false)])) t.put = { gate: held, done };
      else expect(await done).toBe(told);
    };
    act[`Finish${n}`] = async () => {
      if (!t.put) return false;
      t.put.gate.open();
      const result = await t.put.done;
      const winner = env.one<{ r2_key: string } | undefined>("SELECT r2_key FROM blobs WHERE ref_count > 0 OR r2_key IN (SELECT body_key FROM trash WHERE due_at > ?)", Date.now())?.r2_key;
      expect(result).toBe(winner === keys[i] ? "created" : winner ? told : "gone");
      t.put = null;
    };
    act[`Resolve${n}`] = async () => {
      if (t.live || env.one("SELECT 1 FROM shares WHERE slug = ?", slugs[i]!)) return false;
      const found = await store.folderIndex(AUTHOR, [{ path: "index.html", sha256: sha, size: bytes.length, contentType: "text/html" }], token);
      t.index = "files" in found ? found.files : null;
    };
    act[`Commit${n}`] = async () => {
      if (!t.index || t.live) return false;
      const result = await store.createShare({ ...aPage(slugs[i]!, { kind: "site_cas", files: t.index, size: bytes.length, body: undefined, by: token }), title: "t" });
      t.index = null;
      t.live = typeof result === "object";
      expect(t.live).toBe(!!env.one("SELECT 1 FROM shares WHERE slug = ?", slugs[i]!));
    };
    act[`Erase${n}`] = () => store.eraseShare(AUTHOR, slugs[i]!, Date.now());
    act[`Lapse${n}`] = () => sqlite.prepare("UPDATE trash SET due_at = 0 WHERE body_key = ? AND due_at > ?").run(keys[i]!, Date.now()).changes > 0;
  });

  const ledger = sqlite.prepare("SELECT due_at FROM trash WHERE body_key = ?");
  const blob = sqlite.prepare("SELECT r2_key FROM blobs");
  const grants = sqlite.prepare("SELECT 1 FROM blob_grants");
  const shares = sqlite.prepare("SELECT slug FROM shares");
  env.tick(act);
  return {
    act,
    see: async () => {
      const present = new Set((shares.all() as { slug: string }[]).map((s) => s.slug));
      return {
        obj: keys.map((k) => objects.has(k)),
        row: keys.map((k) => due(ledger.get(k), "reserved")),
        owner: keyOf((blob.get() as { r2_key: string } | undefined)?.r2_key),
        grant: !!grants.get(),
        res: state.map((t) => (t.index ? keyOf((JSON.parse(t.index) as Record<string, [string]>)["index.html"]![0]) : 0)),
        sh: state.map((t, i) => (present.has(slugs[i]!) ? "live" : t.live ? "erased" : "none")),
        sees: await Promise.all(tokens.map(async (token) => (await store.missingBlobs(AUTHOR, [sha], token)).length === 0)),
      };
    },
  };
}

test("Cas: one blob, a full and a publisher token, lapses, erases and cleanup", async () => {
  expect((await conforms("Cas", casWorld)).states).toBeGreaterThan(400);
}, 180_000);
