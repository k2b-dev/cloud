import { afterAll, beforeAll, describe, expect, spyOn } from "bun:test";
import { getProcessSync, sql } from "@k2b/cloud";
import { invalidateSettingsCache, writeKey } from "@k2b/cloud/services/settings/store";
import { createRsqlClient } from "@k2b/rsql";
import { bindProcessApplicationId, clearProcessApplicationId } from "../../../../scripts/fixtures/platform";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { requireInfraUrl, testFor, testInfra, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { GridsBase } from "../engine/base";
import type { BaseSchema } from "../engine/model";
import { RsqlHost } from "../engine/rsql-store";
import type { BaseStore } from "../engine/store";
import { getMaxFileSizeBytes } from "../service/file-limits";
import { startGridsTestSync } from "../sync-test-utils";
import { fileSweepBasePage } from "./bases";
import { startV2FileSweep, stopV2FileSweep, sweepBaseFiles, sweepV2Files } from "./file-sweep";
import { PlatformHost } from "./platform-store";

const sweepTest = testFor("database", "valkey", "rsql", "nats");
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
    clearProcessApplicationId();
    await database?.drop();
  }, 30_000);

  sweepTest("the directory uses bounded keyset pages and follows restored object names", async () => {
    await sql`INSERT INTO grids.v2_bases (id, name, object)
      SELECT ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, 'Sweep fixture',
        CASE WHEN n = 101 THEN 'restored-generation' ELSE NULL END FROM generate_series(1, 101) n`;
    try {
      const first = await fileSweepBasePage();
      const second = await fileSweepBasePage(first.at(-1)!.id);
      expect(first).toHaveLength(100);
      expect(first[0]).toEqual({ id: idOf(1), object: idOf(1) });
      expect(second).toEqual([{ id: idOf(101), object: "restored-generation" }]);
      expect(await fileSweepBasePage(second[0]!.id)).toEqual([]);
    } finally {
      await sql`DELETE FROM grids.v2_bases`;
    }
  });

  sweepTest("a pass expires old staging and unused files, preserves claims and audit references, and pins SQL per base", async () => {
    let at = old;
    const object = `files-sweep-${database!.name}`;
    objects.push(object);
    const base = await GridsBase.create(host, object, schema, () => at);
    await sql`INSERT INTO grids.v2_bases (id, name, object) VALUES (${idOf(2)}::uuid, 'Files', ${object})`;
    const stage = async (n: number) => {
      const sha256 = n.toString(16).padStart(64, "0");
      await base.stageFileChunk(actor, { sha256, n: 0, bytes: new Uint8Array([n]), maxBytes: 1 });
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
    // Both sides of the grace boundary: < 48 h only, with a claim inside its 24 h save window.
    at = cutoff;
    const boundary = await stage(5);
    const publishedAtBoundary = await publish(6);
    at = "2026-12-03T00:00:00.000Z";
    await base.claimFile(actor, claimed);
    const active = await stage(7);

    await getMaxFileSizeBytes(); // warm settings independently of the maintenance cost
    const meter = await meterSql();
    try {
      const statements = await meter.during(() => sweepV2Files({ signal: new AbortController().signal, heartbeat: async () => {} }, now));
      expect(statements.filter((statement) => statement.includes("FROM grids.v2_bases"))).toHaveLength(2);
      expect(statements).toHaveLength(2); // one directory page + its empty successor; no per-file or per-base Postgres reads
      let reads = 0;
      const turns: number[] = [];
      const measured: BaseStore = {
        name: base.store.name,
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
      expect({ reads, turns }).toEqual({ reads: 1, turns: [9, 8] }); // schema read, staging turn, header turn
    } finally {
      await meter.close();
      await sql`DELETE FROM grids.v2_bases`;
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
    await sql`INSERT INTO grids.v2_bases (id, name, object) VALUES (${idOf(3)}::uuid, 'Cold placement', ${object})`;
    await getMaxFileSizeBytes();
    const meter = await meterSql();
    try {
      const context = { signal: new AbortController().signal, heartbeat: async () => {} };
      const cold = await meter.during(() => sweepV2Files(context, now));
      expect(cold).toHaveLength(3);
      expect(cold.filter((s) => s.includes("FROM rsql.namespaces"))).toHaveLength(1);
      expect(await meter.during(() => sweepV2Files(context, now))).toHaveLength(2);
    } finally {
      await meter.close();
      await sql`DELETE FROM grids.v2_bases`;
    }
  });
  sweepTest(
    "shutdown cancels an in-flight base read and never starts the next base",
    async () => {
      await sql`INSERT INTO grids.v2_bases (id, name) VALUES (${idOf(1)}::uuid, 'First'), (${idOf(2)}::uuid, 'Next')`;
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
        await sql`DELETE FROM grids.v2_bases`;
      }
    },
    30_000,
  );
});
