// Publish.tla against the real Store: two writers paused at their R2 upload, a gated emptyTrash, erase sweeps with a
// failing bucket, and the clock moved by SQL. Every (state, action) pair of the model runs (formal/trace.ts).
import { expect, test } from "vitest";
import { conforms, type World } from "../formal/trace";
import { AUTHOR, BY, due, gate, storeEnv } from "./model-world";

const SLUG = "aaaaaaaaaaaaaaaaaaaaaa";

function publishWorld(): World {
  const env = storeEnv();
  const { store, sqlite, objects, bucket } = env;
  const W = [0, 1];
  const put = bucket.put.bind(bucket);
  const remove = bucket.delete.bind(bucket);
  const writers = W.map(() => ({ key: "", phase: "idle", result: "none", gates: [gate(), gate()] as const, done: Promise.resolve() }));
  let starting = 0;
  let cron: { gate: ReturnType<typeof gate>; done: Promise<unknown> } | null = null;
  let taking: ReturnType<typeof gate> | null = null;
  bucket.put = (async (key: string, value: Uint8Array) => {
    const w = writers[starting]!;
    w.key = key;
    await w.gates[0].pass();
    await put(key, value);
    await w.gates[1].pass();
  }) as unknown as R2Bucket["put"];
  bucket.delete = (async (keys: string | string[]) => {
    await remove(keys);
    const held = taking;
    taking = null;
    await held?.pass();
  }) as R2Bucket["delete"];

  const input = { author: AUTHOR, slug: SLUG, tokenId: BY, limit: 1 << 30, kind: "page" as const, files: null, size: 3, expiry: { at: null, set: false } };
  const publish = [
    () => store.createShare({ ...input, body: "<p>", title: "t", description: null, tags: "{}", now: Date.now() }),
    () => store.addVersion({ ...input, body: "<b>", now: Date.now() }),
  ];
  const act: World["act"] = {};
  for (const i of W) {
    const w = writers[i]!;
    act[`Begin(${i + 1})`] = async () => {
      if (w.phase !== "idle") return false;
      starting = i;
      w.phase = "uploading";
      w.done = publish[i]!().then((r) => void (w.result = r), () => void (w.result = "error"));
      await w.gates[0].arrived;
    };
    act[`Upload(${i + 1})`] = async () => {
      if (w.phase !== "uploading") return false;
      w.phase = "stored";
      w.gates[0].open();
      await w.gates[1].arrived;
    };
    act[`UploadFails(${i + 1})`] = async () => {
      if (w.phase !== "uploading") return false;
      w.phase = "done";
      w.gates[0].fail(new Error("upload failed"));
      await w.done;
      expect(w.result).toBe("error");
    };
    act[`Commit(${i + 1})`] = async () => {
      if (w.phase !== "stored") return false;
      w.phase = "done";
      w.gates[1].open();
      await w.done;
      expect(w.result).toBe(version.get(w.key) ? "written" : "gone");
    };
    act[`Lapse(${i + 1})`] = () => sqlite.prepare("UPDATE trash SET due_at = 0 WHERE body_key = ? AND due_at > ?").run(w.key, Date.now()).changes > 0;
  }
  Object.assign(act, {
    Delete: () => store.deleteShare(AUTHOR, SLUG, BY, Date.now()),
    Expire: () => void sqlite.prepare("UPDATE shares SET expires_at = 1 WHERE slug = ? AND expires_at IS NULL AND slug IN (SELECT slug FROM versions)").run(SLUG),
    Purge: () => store.expire(Date.now()),
    Erase: () => store.eraseShare(AUTHOR, SLUG, Date.now()),
    Sweep: () => store.drainEraseSweeps(),
    SweepFails: async () => {
      env.hooks.failBucketDelete = true;
      await store.drainEraseSweeps().catch(() => {});
      env.hooks.failBucketDelete = false;
    },
    Retry: () => sqlite.prepare("UPDATE erase_sweeps SET due_at = 0 WHERE due_at > ?").run(Date.now()).changes > 0,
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
  } satisfies World["act"]);

  const share = sqlite.prepare("SELECT deleted_at, expires_at, (SELECT COUNT(*) FROM versions v WHERE v.slug = s.slug) AS versions FROM shares s WHERE slug = ?");
  const version = sqlite.prepare("SELECT 1 FROM versions WHERE body_key = ?");
  const ledger = sqlite.prepare("SELECT due_at FROM trash WHERE body_key = ?");
  const erasing = sqlite.prepare("SELECT due_at FROM erase_sweeps WHERE slug = ?");
  env.tick(act);
  return {
    act,
    see: () => {
      const s = share.get(SLUG) as { deleted_at: number | null; expires_at: number | null; versions: number } | undefined;
      return {
        share: !s ? "none" : s.deleted_at === null ? "live" : s.versions ? "deleted" : "tombstone",
        lapsed: !!s && s.versions > 0 && s.expires_at !== null && s.expires_at <= Date.now(),
        obj: writers.map((w) => objects.has(w.key)),
        ver: writers.map((w) => !!version.get(w.key)),
        row: writers.map((w) => due(ledger.get(w.key), "reserved")),
        sweep: due(erasing.get(SLUG), "backoff"),
      };
    },
  };
}

test("Publish: bodies, ledger, expiry, erase and cleanup interleaved with two writers", async () => {
  expect((await conforms("Publish", publishWorld)).pairs).toBeGreaterThan(9_000);
}, 180_000);
