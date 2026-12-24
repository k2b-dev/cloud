import { afterAll, beforeAll, describe, expect, spyOn } from "bun:test";
import { getProcessSync, sql, storage } from "@k2b/cloud";
import { invalidateSettingsCache, writeKey } from "@k2b/cloud/services/settings/store";
import { createRsqlClient } from "@k2b/rsql";
import { bindProcessApplicationId, clearProcessApplicationId } from "../../../../../../scripts/fixtures/platform";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { requireInfraUrl, testFor, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { app } from "../config";
import { GridsBase } from "../engine/base";
import { FILE_CHUNK, FILE_STAGING_IDLE_MS } from "../engine/files";
import type { BaseSchema } from "../engine/model";
import { RsqlHost } from "../engine/rsql-store";
import type { BaseStore } from "../engine/store";
import { testUuid } from "../integration-test-utils";
import { startGridsTestSync } from "../sync-test-utils";
import { migrateRetainedFiles, sweepAttachmentArea } from "./attachment-maintenance";
import { fileSweepBasePage, fileSweepStart } from "./bases";
import { getMaxFileSizeBytes } from "./file-limits";
import { attachmentPrefix } from "./file-objects";
import { clearTestObjects, configureTestObjects } from "./file-objects.test-fixture";
import { fileSweepScheduler, startV2FileSweep, stopV2FileSweep, sweepBaseFiles, sweepV2Files } from "./file-sweep";
import { PlatformHost } from "./platform-store";

const sweepTest = testFor("database", "valkey", "rsql", "nats");
const attachmentTest = testFor("s3", "database", "valkey", "rsql", "nats");
const ready = () => testInfra.database && testInfra.valkey && testInfra.rsql && testInfra.nats;
const actor = { id: "account:file-sweep-fixture" };
const now = new Date("2026-12-03T12:00:00.000Z");
const old = "2026-11-30T12:00:00.000Z";
const cutoff = "2026-12-01T12:00:00.000Z";
const schema: BaseSchema = {
  version: 1,
  tables: [{ name: "draft", label: "Drafts", fields: [{ name: "scan", type: "file" }], rules: {} }],
};
const idOf = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("Grids scheduled attachment cleanup", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;
  let stopSync: (() => Promise<void>) | undefined;
  const host = new PlatformHost(async () => 64 * 1024 * 1024);
  const objects: string[] = [];

  beforeAll(async () => {
    if (!ready()) return;
    database = await useMigratedDatabase("grids_file_sweep");
    clearProcessApplicationId();
    bindProcessApplicationId("grids");
    await configureTestObjects();
    const url = new URL(requireInfraUrl("rsql"));
    await writeKey("rsql.url", url.toString().replace(/\/+$/, ""));
    await writeKey("rsql.api_token", process.env.RSQL_API_TOKEN ?? "cloud-code-test-token");
    await writeKey("rsql.allowed_targets", [url.hostname]);
    await invalidateSettingsCache(["rsql.url", "rsql.api_token", "rsql.allowed_targets"]);
    stopSync = await startGridsTestSync();
  }, 120_000);

  afterAll(async () => {
    await stopV2FileSweep();
    if (database) for (const object of objects) await host.remove(object);
    await stopSync?.();
    if (database) await clearTestObjects(objects);
    clearProcessApplicationId();
    await database?.drop();
  }, 30_000);

  attachmentTest(
    "old and retired RSQL databases migrate safely, including zero bytes and a retryable checkpoint",
    async () => {
      const area = testUuid();
      const archived = area + ":backup:v1";
      const raw = new RsqlHost(
        createRsqlClient({ url: requireInfraUrl("rsql"), token: process.env.RSQL_API_TOKEN ?? "cloud-code-test-token" }),
        "sweep",
      );
      objects.push(area);
      const files = [new Uint8Array(), new Uint8Array(FILE_CHUNK + 21).fill(23)];
      const build = async (target: string) => {
        const name = new Bun.CryptoHasher("sha256").update(target).digest("hex").slice(0, 40);
        const oldBase = await GridsBase.create(raw, name, schema, () => old);
        await sql`INSERT INTO rsql.namespaces (app_id,object_id,namespace,server_url)
        VALUES ('grids',${target},${oldBase.store.name},${requireInfraUrl("rsql").replace(/\/+$/, "")})`;
        for (const bytes of files) {
          const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
          await oldBase.stageFile(actor, { sha256, bytes, maxBytes: Math.max(bytes.length, 1) });
          await oldBase.publishFile(actor, {
            sha256,
            size: bytes.length,
            type: "image/png",
            chunks: Math.max(1, Math.ceil(bytes.length / FILE_CHUNK)),
            uploadId: (await oldBase.readFileUpload(sha256))!.uploadId,
          });
          await oldBase.insert(actor, "draft", { scan: `file:${sha256}:image.png` });
        }
        return oldBase;
      };
      const current = await build(area);
      await sql`INSERT INTO grids.bases (id,name) VALUES (${area}::uuid,'Migrating')`;
      const backup = await build(archived);
      await backup.store.transaction([{ sql: "INSERT INTO grids_meta(key,value) VALUES ('retired','1')" }]);
      const stop = new AbortController();
      await expect(migrateRetainedFiles(host, area, { signal: stop.signal, heartbeat: async () => stop.abort() })).rejects.toThrow();
      expect(await current.store.query("SELECT n FROM grids_file_chunks")).toHaveLength(3);
      const context = { signal: new AbortController().signal, heartbeat: async () => {} };
      await migrateRetainedFiles(host, area, context);
      for (const store of [current.store, backup.store]) {
        expect(await store.query("SELECT name FROM sqlite_schema WHERE name='grids_file_chunks'")).toEqual([]);
        expect(await store.query("SELECT object_id FROM grids_file_objects")).toHaveLength(2);
      }
      const active = await GridsBase.open(await host.open(area), () => old);
      for (const bytes of files) {
        const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
        expect(await active.readFileChunk(sha256, 0)).toEqual(bytes.slice(0, FILE_CHUNK));
      }
      await expect(GridsBase.open(await host.open(archived), () => old)).rejects.toMatchObject({ code: "moved" });
      expect((await sql`SELECT attachments_external FROM grids.bases WHERE id=${area}::uuid`)[0]?.attachments_external).toBe(true);
      await sql`DELETE FROM grids.bases WHERE id=${area}::uuid`;
      await clearTestObjects([area]);
    },
    30000,
  );

  attachmentTest(
    "a copy keeps its object through active cleanup, failed inventory, grace and a permanent purge",
    async () => {
      const id = testUuid();
      objects.push(id);
      const base = await GridsBase.create(host, id, schema, () => old);
      await sql`INSERT INTO grids.bases (id,name) VALUES (${id}::uuid,'Cleanup')`;
      const prefix = attachmentPrefix(id);
      const bytes = new Uint8Array([5, 2, 7]);
      const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
      await base.stageFile(actor, { sha256, bytes, maxBytes: 3 });
      await base.publishFile(actor, {
        sha256,
        type: "image/png",
        size: 3,
        chunks: 1,
        uploadId: (await base.readFileUpload(sha256))!.uploadId,
      });
      const key = prefix + (await base.readFile(sha256))!.objectId;
      const context = { signal: new AbortController().signal, heartbeat: async () => {} };
      const copy = await base.store.duplicate("v1");
      const orphan = prefix + "b".repeat(32);
      await storage.file(orphan).write(bytes);
      // Take the test boundary from the actual store's stamps, regardless of the machine's date.
      const list = (await storage.list({ prefix })).contents ?? [];
      const times = list.map((f) => Date.parse(f.lastModified!));
      expect(times).toHaveLength(2);
      const past = new Date(Math.min(...times));
      const future = new Date(Math.max(...times) + 1);
      try {
        await sweepBaseFiles(base.store, context, { olderThan: cutoff, maxBytes: 3 });
        expect(await base.readFile(sha256)).toBeNull();
        await sweepAttachmentArea(host, id, past, context);
        expect(await storage.file(orphan).exists()).toBe(true);
        const broken = spyOn(host, "open").mockRejectedValueOnce(new Error("Inventory unavailable"));
        try {
          await expect(sweepAttachmentArea(host, id, future, context)).rejects.toThrow();
        } finally {
          broken.mockRestore();
        }
        expect(await storage.file(orphan).exists()).toBe(true);
        await sweepAttachmentArea(host, id, future, context);
        expect(await storage.file(orphan).exists()).toBe(false);
        expect(await storage.file(key).exists()).toBe(true);
        const kept = await GridsBase.open(copy, () => old);
        expect(await kept.readFileChunk(sha256, 0)).toEqual(bytes);
        expect(await host.purgePage(id, context.signal)).toBe(true);
        expect(await storage.file(key).exists()).toBe(false);
        expect(await host.purgePage(id, context.signal)).toBe(true);
      } finally {
        await sql`DELETE FROM grids.bases WHERE id=${id}::uuid`;
        await sql`DELETE FROM grids.attachment_areas WHERE area=${id}`;
      }
    },
    30000,
  );

  sweepTest("the directory uses bounded keyset pages and follows restored object names", async () => {
    await sql`INSERT INTO grids.bases (id, name, object)
      SELECT ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, 'Sweep fixture',
        CASE WHEN n = 101 THEN 'restored-generation' ELSE NULL END FROM generate_series(1, 101) n`;
    try {
      const first = await fileSweepBasePage();
      const second = await fileSweepBasePage(first.at(-1)!.id);
      expect(first).toHaveLength(100);
      expect(first[0]).toEqual({ id: idOf(1), object: idOf(1), migrate: true });
      expect(second).toEqual([{ id: idOf(101), object: "restored-generation", migrate: true }]);
      expect(await fileSweepBasePage(second[0]!.id)).toEqual([]);
      const slots = [0, 1, 100, 101].map((hour) => new Date(hour * 3_600_000));
      expect(await Promise.all(slots.map((slot) => fileSweepStart(slot)))).toEqual([idOf(1), idOf(2), idOf(101), idOf(1)]);
      expect(await fileSweepBasePage(idOf(99), undefined, idOf(100))).toEqual([{ id: idOf(100), object: idOf(100), migrate: true }]);
    } finally {
      await sql`DELETE FROM grids.bases`;
    }
  });

  attachmentTest("a pass expires old staging and unused files, preserves claims and audit references, and pins SQL per base", async () => {
    let at = old;
    const object = `files-sweep-${database!.name}`;
    objects.push(object);
    const base = await GridsBase.create(host, object, schema, () => at);
    await sql`INSERT INTO grids.bases (id, name, object,attachments_external) VALUES (${idOf(2)}::uuid, 'Files', ${object},true)`;
    const stage = async (n: number) => {
      const bytes = new Uint8Array([n]);
      const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
      await base.stageFile(actor, { sha256, bytes, maxBytes: 1 });
      return sha256;
    };
    const publish = async (n: number) => {
      const sha256 = await stage(n);
      await base.publishFile(actor, {
        sha256,
        type: "text/plain",
        size: 1,
        chunks: 1,
        uploadId: (await base.readFileUpload(sha256))!.uploadId,
      });
      return sha256;
    };
    const abandoned = await stage(1);
    const unused = await publish(2);
    const claimed = await publish(3);
    const history = await publish(4);
    const row = await base.insert(actor, "draft", { scan: `file:${history}:scan.txt` });
    await base.update(actor, "draft", row, { scan: null });
    // Both sides of the idle boundary; recent staging and a recent deduplicated claim stay.
    at = cutoff;
    const boundary = await stage(5);
    const publishedAtBoundary = await publish(6);
    at = "2026-12-03T00:00:00.000Z";
    await base.claimFile(actor, claimed);
    const active = await stage(7);

    await getMaxFileSizeBytes(); // warm settings independently of the maintenance cost
    await app.settings.get("grids.base_bytes");
    const meter = await meterSql();
    try {
      const statements = await meter.during(() => sweepV2Files({ signal: new AbortController().signal, heartbeat: async () => {} }, now));
      expect(statements.filter((statement) => statement.includes("FROM grids.bases"))).toHaveLength(3);
      expect(statements.filter((s) => s.includes("grids.attachment_areas"))).toHaveLength(1);
      expect(statements.filter((s) => s.includes("FROM settings.entries"))).toHaveLength(1); // one store listing for the whole area
      expect(statements).toHaveLength(6); // receipts, rotation, two directory pages, area page, S3 settings
      let reads = 0;
      const turns: number[] = [];
      const measured: BaseStore = {
        name: base.store.name,
        objects: base.store.objects,
        query: (sql, params) => {
          reads++;
          return base.store.query(sql, params);
        },
        transaction: (statements) => {
          turns.push(statements.length);
          return base.store.transaction(statements);
        },
        exportFile: () => base.store.exportFile(),
        duplicate: (id) => base.store.duplicate(id),
      };
      const perBase = await meter.during(() =>
        sweepBaseFiles(measured, { signal: new AbortController().signal, heartbeat: async () => {} }, { olderThan: cutoff, maxBytes: 1 }),
      );
      expect(perBase).toEqual([]);
      // Schema read, staging turn, header turn: freezing the header page and marking its references add two statements.
      expect({ reads, turns }).toEqual({ reads: 1, turns: [9, 10] });
    } finally {
      await meter.close();
      await sql`DELETE FROM grids.bases`;
      await clearTestObjects([object]);
    }
    expect(await base.readFileUpload(abandoned)).toBeNull();
    expect(await base.readStagedFileChunk(abandoned, 0)).toBeNull();
    expect(await base.readFile(unused)).toBeNull();
    expect(await base.readFile(claimed)).not.toBeNull();
    expect(await base.readFile(history)).not.toBeNull();
    expect(await base.readFile(publishedAtBoundary)).not.toBeNull();
    expect(await base.readFileUpload(boundary)).not.toBeNull();
    expect(await base.readFileUpload(active)).not.toBeNull();
    expect(await base.store.query("SELECT sha256 FROM grids_file_audit_refs WHERE sha256 = ?", [history])).not.toEqual([]);
  });

  sweepTest(
    "lifecycle registers the hourly schedule once and can restart after drain",
    async () => {
      await startV2FileSweep();
      await startV2FileSweep();
      const scheduler = getProcessSync().scheduler({ id: "grids:v2-file-sweep" });
      const schedules = await scheduler.list();
      expect(schedules).toHaveLength(1);
      expect(schedules[0]).toMatchObject({ id: "grids:v2-files:cleanup", cron: "41 * * * *", timezone: "UTC" });
      const first = await scheduler.runNow({ id: "grids:v2-files:cleanup", requestId: "before-stop" });
      expect(await scheduler.awaitRun({ id: "grids:v2-files:cleanup", runId: first.runId, timeoutMs: 10_000 })).toEqual({
        completed: true,
      });
      await stopV2FileSweep();
      await startV2FileSweep();
      const second = await scheduler.runNow({ id: "grids:v2-files:cleanup", requestId: "after-stop" });
      expect(await scheduler.awaitRun({ id: "grids:v2-files:cleanup", runId: second.runId, timeoutMs: 10_000 })).toEqual({
        completed: true,
      });
      await stopV2FileSweep();
    },
    30_000,
  );
  sweepTest("a cold base placement adds exactly one PostgreSQL statement, independent of file count", async () => {
    const object = `files-sweep-cold-${database!.name}`;
    const name = new Bun.CryptoHasher("sha256").update(object).digest("hex").slice(0, 40);
    const raw = new RsqlHost(
      createRsqlClient({ url: requireInfraUrl("rsql"), token: process.env.RSQL_API_TOKEN ?? "cloud-code-test-token" }),
      "sweep",
    );
    // Build through the engine adapter so the platform has never cached this placement.
    const base = await GridsBase.create(raw, name, schema, () => old);
    objects.push(object);
    await sql`INSERT INTO rsql.namespaces (app_id, object_id, namespace, server_url)
      VALUES ('grids', ${object}, ${base.store.name}, ${requireInfraUrl("rsql").replace(/\/+$/, "")})`;
    await sql`INSERT INTO grids.bases (id, name, object,attachments_external) VALUES (${idOf(3)}::uuid, 'Cold placement', ${object},true)`;
    await getMaxFileSizeBytes();
    await app.settings.get("grids.base_bytes");
    const meter = await meterSql();
    try {
      const context = { signal: new AbortController().signal, heartbeat: async () => {} };
      const cold = await meter.during(() => sweepV2Files(context, now));
      expect(cold).toHaveLength(6);
      expect(cold.filter((s) => s.includes("FROM rsql.namespaces"))).toHaveLength(1);
      expect(await meter.during(() => sweepV2Files(context, now))).toHaveLength(5);
    } finally {
      await meter.close();
      await sql`DELETE FROM grids.bases`;
    }
  });
  attachmentTest("freshly resumed blocks survive the idle sweep and lowered limits still permit old-file cleanup", async () => {
    let at = old;
    const object = `files-sweep-resumed-${database!.name}`;
    objects.push(object);
    const base = await GridsBase.create(host, object, schema, () => at);
    await sql`INSERT INTO grids.bases (id, name, object) VALUES (${idOf(4)}::uuid, 'Resumed and lowered', ${object})`;
    const block = async (...content: number[]) => {
      const bytes = new Uint8Array(content);
      const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
      await base.stageFile(actor, { sha256, bytes, maxBytes: bytes.length });
      return sha256;
    };
    const resumed = await block(1, 2, 3);
    const staged = await block(2, 3, 4);
    const published = await block(1, 2, 3, 4, 5);
    await base.publishFile(actor, {
      sha256: published,
      type: "text/plain",
      size: 5,
      chunks: 1,
      uploadId: (await base.readFileUpload(published))!.uploadId,
    });
    const marker = await base.readFileUpload(resumed);
    at = new Date(Date.parse(old) + FILE_STAGING_IDLE_MS - 60_000).toISOString();
    await block(1, 2, 3); // identical block, another successful staging activity
    const sweptAt = new Date(Date.parse(old) + FILE_STAGING_IDLE_MS + 60_000);
    await writeKey("grids.max_file_size_mb", 1 / 1024 / 1024);
    await invalidateSettingsCache(["grids.max_file_size_mb"]);
    try {
      expect(await getMaxFileSizeBytes()).toBe(1);
      await sweepV2Files({ signal: new AbortController().signal, heartbeat: async () => {} }, sweptAt);
      expect(await base.readFileUpload(resumed)).toMatchObject({ uploadId: expect.not.stringMatching(marker!.uploadId), startedAt: at });
      expect(await base.readStagedFileChunk(resumed, 0)).toEqual(new Uint8Array([1, 2, 3]));
      expect(await base.readFileUpload(staged)).toBeNull();
      expect(await base.readStagedFileChunk(staged, 0)).toBeNull();
      expect(await base.readFile(published)).toBeNull();
    } finally {
      await writeKey("grids.max_file_size_mb", 10);
      await invalidateSettingsCache(["grids.max_file_size_mb"]);
      await sql`DELETE FROM grids.bases`;
    }
  });
  attachmentTest("lowering the quota for new bases does not prevent cleanup of a larger existing file", async () => {
    const object = `files-sweep-existing-quota-${database!.name}`;
    objects.push(object);
    const base = await GridsBase.create(host, object, schema, () => old);
    await sql`INSERT INTO grids.bases (id, name, object) VALUES (${idOf(5)}::uuid, 'Existing quota', ${object})`;
    const bytes = new Uint8Array(1_048_577).fill(1);
    const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
    const chunks = Math.ceil(bytes.length / FILE_CHUNK);
    await base.stageFile(actor, { sha256, bytes, maxBytes: bytes.length });
    await base.publishFile(actor, {
      sha256,
      type: "application/octet-stream",
      size: bytes.length,
      chunks,
      uploadId: (await base.readFileUpload(sha256))!.uploadId,
    });
    const previous = await app.settings.get("grids.base_bytes");
    await writeKey("grids.base_bytes", 1_048_576); // valid minimum, applies only to newly created bases
    await invalidateSettingsCache(["grids.base_bytes"]);
    try {
      await sweepV2Files({ signal: new AbortController().signal, heartbeat: async () => {} }, now);
      expect(await base.readFile(sha256)).toBeNull();
      expect(await base.readFileChunk(sha256, 0)).toBeNull();
    } finally {
      await writeKey("grids.base_bytes", previous);
      await invalidateSettingsCache(["grids.base_bytes"]);
      await sql`DELETE FROM grids.bases`;
    }
  });
  sweepTest("successive interrupted slots reach every base first, including the wraparound", async () => {
    await sql`INSERT INTO grids.bases (id, name)
      SELECT ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, 'Rotating' FROM generate_series(1, 3) n`;
    let controller = new AbortController();
    const first: string[] = [];
    const original = PlatformHost.prototype.open;
    const open = spyOn(PlatformHost.prototype, "open").mockImplementation(async function (this: PlatformHost, id, signal) {
      const store = await original.call(this, id, signal);
      first.push(id);
      controller.abort(); // simulate shutdown as soon as the first base starts
      return store;
    });
    try {
      for (let hour = 0; hour < 3; hour++) {
        controller = new AbortController();
        await expect(
          sweepV2Files({ signal: controller.signal, heartbeat: async () => {} }, now, new Date(hour * 3_600_000)),
        ).rejects.toThrow();
      }
      expect(first).toEqual([idOf(2), idOf(3), idOf(1)]);
    } finally {
      open.mockRestore();
      await sql`DELETE FROM grids.bases`;
    }
  });
  for (const phase of ["create", "process"] as const) {
    sweepTest(
      `a stop during scheduler ${phase} drains startup before a later restart`,
      async () => {
        const scheduler = fileSweepScheduler();
        const entered = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const originalCreate = scheduler.create.bind(scheduler);
        const originalProcess = scheduler.process.bind(scheduler);
        // Separate typed spies keep each public signature intact.
        const spy =
          phase === "create"
            ? spyOn(scheduler, "create").mockImplementation(async (definition) => {
                entered.resolve();
                await release.promise;
                return originalCreate(definition);
              })
            : spyOn(scheduler, "process").mockImplementation(async (options) => {
                entered.resolve();
                await release.promise;
                return originalProcess(options);
              });
        const started = startV2FileSweep();
        await entered.promise;
        let stopped = false;
        const stop = stopV2FileSweep().then(() => {
          stopped = true;
        });
        try {
          await Promise.resolve();
          await Promise.resolve();
          expect(stopped).toBe(false);
          release.resolve();
          await Promise.all([started, stop]);
          spy.mockRestore();
          await startV2FileSweep();
          const run = await scheduler.runNow({ id: "grids:v2-files:cleanup", requestId: `restart-after-${phase}` });
          expect(await scheduler.awaitRun({ id: "grids:v2-files:cleanup", runId: run.runId, timeoutMs: 10_000 })).toEqual({
            completed: true,
          });
        } finally {
          release.resolve();
          await Promise.allSettled([started, stop]);
          spy.mockRestore();
          await stopV2FileSweep();
        }
      },
      30_000,
    );
  }
  sweepTest(
    "shutdown cancels an in-flight base read and never starts the next base",
    async () => {
      await sql`INSERT INTO grids.bases (id, name) VALUES (${idOf(1)}::uuid, 'First'), (${idOf(2)}::uuid, 'Next')`;
      const entered = Promise.withResolvers<AbortSignal>();
      const open = spyOn(PlatformHost.prototype, "open").mockImplementation(async (_id, signal) => {
        if (!signal) throw new Error("Maintenance must propagate its shutdown signal");
        const store: BaseStore = {
          name: "in-flight-read",
          query: () =>
            new Promise((_, reject) => {
              signal.addEventListener("abort", () => reject(signal.reason), { once: true });
              entered.resolve(signal);
            }),
          transaction: async () => {
            throw new Error("No write may follow the cancelled read");
          },
          exportFile: async () => {
            throw new Error("No export in maintenance");
          },
          duplicate: async () => {
            throw new Error("No duplicate in maintenance");
          },
        };
        return store;
      });
      try {
        await startV2FileSweep();
        await getProcessSync().scheduler({ id: "grids:v2-file-sweep" }).runNow({ id: "grids:v2-files:cleanup", requestId: "cancel-read" });
        const signal = await entered.promise;
        await stopV2FileSweep();
        expect(signal.aborted).toBe(true);
        expect(open).toHaveBeenCalledTimes(1);
      } finally {
        await stopV2FileSweep();
        open.mockRestore();
        await sql`DELETE FROM grids.bases`;
      }
    },
    30_000,
  );
});
