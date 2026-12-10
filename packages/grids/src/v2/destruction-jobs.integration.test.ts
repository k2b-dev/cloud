import { afterAll, afterEach, beforeAll, describe, expect, setSystemTime, spyOn } from "bun:test";
import { bindProcessSync, getProcessSync, sql, unbindProcessSync } from "@k2b/cloud";
import type { User } from "@k2b/cloud/contracts";
import { createAppEventTestHarness } from "@k2b/cloud/events/testing";
import type { AuthContext } from "@k2b/cloud/server";
import { serviceAccounts } from "@k2b/cloud/services";
import { invalidateSettingsCache, writeKey } from "@k2b/cloud/services/settings/store";
import { Hono } from "hono";
import { bindProcessApplicationId, clearProcessApplicationId } from "../../../../scripts/fixtures/platform";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { requireInfraUrl, testFor, testInfra, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import api from "../api/v2-retention";
import { gridsCapabilities } from "../capabilities";
import { GridsBase } from "../engine/base";
import { advanceDestructionFence } from "../engine/destruction-fence";
import { frozenClock } from "../engine/engine.test-fixture";
import { applySchema } from "../engine/schema-change";
import { GridsDbError } from "../engine/store";
import { activeTableIdentity } from "../engine/table-lifetimes";
import { testUuid } from "../integration-test-utils";
import { startGridsTestSync } from "../sync-test-utils";
import { type BaseCaller, grantBaseAccess } from "./access";
import { createBase, deleteBase, openBase, restoreBackup } from "./bases";
import { DESTRUCTION_LEASE_MS, DestructionInputSchema, DestructionSchema } from "./destruction-contracts";
import {
  cancelDestruction,
  createDestruction,
  getDestruction,
  loadDestruction,
  reconcileDestructions,
  retryDestruction,
  runDestruction,
  startV2Destructions,
  stopV2Destructions,
  submitDestruction,
} from "./destruction-jobs";
import { PlatformHost } from "./platform-store";
import * as records from "./records";
import { createHold, releaseHold, setRetentionPolicy } from "./retention";
import { installRetentionGuards } from "./retention-guard";

const jobTest = testFor("database", "valkey", "rsql", "nats");
const person = (name: string): User => ({
  id: testUuid(),
  uid: `destruction-${name}`,
  provider: "local",
  profile: "user",
  roles: ["user"],
  givenname: name,
  sn: "Fixture",
  displayName: `${name} Fixture`,
  mail: null,
  avatarHash: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
  ipa: null,
});
const callerOf = (user: User): BaseCaller => ({ actor: { kind: "user", user }, accessSubject: { type: "user", userId: user.id } });
const context = (signal = new AbortController().signal) => ({
  signal,
  heartbeat: async () => {},
  resubmit: (_options: { delayMs: number }) => {},
});

describe("Grids durable destruction jobs", () => {
  const anna = person("Anna"),
    ben = person("Ben");
  const caller = callerOf(anna),
    other = callerOf(ben);
  let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;
  let stopSync: (() => Promise<void>) | undefined;
  const bases: string[] = [];
  beforeAll(async () => {
    if (!testInfra.database || !testInfra.valkey || !testInfra.rsql || !testInfra.nats) return;
    database = await useMigratedDatabase("grids_destruction_jobs");
    clearProcessApplicationId();
    bindProcessApplicationId("grids");
    createAppEventTestHarness("grids", gridsCapabilities);
    const url = new URL(requireInfraUrl("rsql"));
    await writeKey("rsql.url", url.toString().replace(/\/+$/, ""));
    await writeKey("rsql.api_token", process.env.RSQL_API_TOKEN ?? "cloud-code-test-token");
    await writeKey("rsql.allowed_targets", [url.hostname]);
    await invalidateSettingsCache(["rsql.url", "rsql.api_token", "rsql.allowed_targets"]);
    stopSync = await startGridsTestSync();
    for (const user of [anna, ben])
      await sql`INSERT INTO auth.users(id,uid,provider,profile,display_name) VALUES(${user.id}::uuid,${user.uid},'local','user',${user.displayName})`;
    installRetentionGuards();
  }, 120_000);
  afterEach(async () => {
    await stopV2Destructions();
    setSystemTime();
  });
  afterAll(async () => {
    await stopV2Destructions();
    if (database) for (const id of bases) await deleteBase(id, caller).catch(() => undefined);
    await stopSync?.();
    clearProcessApplicationId();
    await database?.drop();
  });

  const fixture = async (count = 2) => {
    setSystemTime(new Date("2026-12-10T12:00:00Z"));
    const made = await createBase({ name: "Destruction fixture" }, caller);
    if (!made.ok) throw new Error(made.error.message);
    const id = made.data.id;
    bases.push(id);
    const opened = await openBase(id, caller, "admin");
    if (!opened.ok) throw new Error(opened.error.message);
    const base = new GridsBase(opened.data.store, opened.data.schema, frozenClock());
    await applySchema(
      base,
      { id: `account:${anna.id}` },
      { version: 2, tables: [{ name: "entry", label: "Entries", fields: [{ name: "body", type: "text" }], rules: {} }] },
      { expectVersion: 1, backupName: "job-fixture" },
    );
    const tableId = await activeTableIdentity(base.store, "entry");
    const policy = await setRetentionPolicy(id, "entry", { tableId, revision: 0, minimumDays: 1 }, caller);
    if (!policy.ok) throw new Error(policy.error.message);
    const items = [];
    for (let n = 0; n < count; n++) {
      const record = await base.insert({ id: `account:${anna.id}` }, "entry", { body: "Fictional draft" });
      await base.delete({ id: `account:${anna.id}` }, "entry", record);
      const trash = await base.getTrashed("entry", record);
      if (!trash) throw new Error("Missing fixture tombstone");
      items.push({
        table: "entry",
        tableId,
        recordId: String(record),
        revision: Number(trash.record.revision),
        deletionId: trash.deletion.deletionId,
      });
    }
    return { id, base, input: { id: testUuid(), generation: 0, items } };
  };
  const done = async (id: string) => {
    const deadline = AbortSignal.timeout(15_000);
    while (true) {
      deadline.throwIfAborted();
      const row = await loadDestruction(id);
      if (row && !["running", "queued"].includes(row.status)) return row;
      await Bun.sleep(20);
    }
  };

  jobTest("commits an immutable bounded intent and audit before queue submission, even when NATS is unavailable", async () => {
    const f = await fixture();
    const sync = getProcessSync();
    unbindProcessSync();
    try {
      const made = await createDestruction(f.id, f.input, caller);
      expect(made).toMatchObject({ ok: true, data: { status: "failed", error: "queue_unavailable" } });
      const row = await loadDestruction(f.input.id);
      expect(row?.results.map((item) => item.state)).toEqual(["pending", "pending"]);
      expect(Object.keys(row!.authority)).toEqual(["actor", "subject"]);
      const audit = await sql`SELECT id FROM audit.events WHERE action='grids.destruction.confirm' AND metadata->>'jobId'=${f.input.id}`;
      expect(audit).toHaveLength(1);
      expect(await createDestruction(f.id, f.input, caller)).toMatchObject({ ok: true, data: { id: f.input.id } });
      expect(await createDestruction(f.id, { ...f.input, items: f.input.items.slice(1) }, caller)).toMatchObject({
        ok: false,
        error: { status: 409 },
      });
      expect(await f.base.getTrashed("entry", 1)).not.toBeNull();
    } finally {
      bindProcessSync(sync);
    }
    expect(await retryDestruction(f.id, f.input.id, caller)).toMatchObject({ ok: true, data: { status: "queued", attempt: 2 } });
    await startV2Destructions();
    expect((await done(f.input.id)).results.every((item) => item.state === "done")).toBe(true);
  });

  jobTest("the durable consumer finishes exact per-item purges once and rejects oversized or duplicate selections", async () => {
    const f = await fixture();
    expect(DestructionInputSchema.safeParse({ ...f.input, items: [...f.input.items, ...f.input.items] }).success).toBe(false);
    expect(DestructionInputSchema.safeParse({ ...f.input, items: Array.from({ length: 21 }, () => f.input.items[0]) }).success).toBe(false);
    expect(await createDestruction(f.id, f.input, other)).toMatchObject({ ok: false, error: { status: 404 } });
    await createDestruction(f.id, f.input, caller);
    await startV2Destructions();
    const row = await done(f.input.id);
    expect(row.status).toBe("done");
    await runDestruction(row.id, row.attempt, context());
    expect(await f.base.getTrashed("entry", 1)).toBeNull();
    const purges = await sql<{ completed_at: Date | null }[]>`SELECT * FROM grids.record_purges WHERE base_id=${f.id}::uuid`;
    expect(purges).toHaveLength(2);
    expect(purges.every((purge) => purge.completed_at)).toBe(true);
    const read = await getDestruction(f.id, row.id, caller);
    if (!read.ok) throw new Error(read.error.message);
    expect(DestructionSchema.safeParse(read.data).success).toBe(true);
    expect(
      (await f.base.store.query("SELECT count(*) AS n FROM grids_audit WHERE before IS NOT NULL OR after IS NOT NULL"))[0]!.n,
    ).toBeGreaterThan(0);
  });

  jobTest("a Hold after the first success leaves a visible partial result; retry resumes only unfinished items", async () => {
    const f = await fixture(3);
    const holdId = testUuid();
    const original = records.purgeRecord;
    let calls = 0;
    const observed = spyOn(records, "purgeRecord").mockImplementation(async (...args) => {
      const result = await original(...args);
      if (++calls === 1)
        expect((await createHold(f.id, { id: holdId, scope: { type: "base" }, reason: "Preserve remaining drafts" }, caller)).ok).toBe(
          true,
        );
      return result;
    });
    try {
      await createDestruction(f.id, f.input, caller);
      await runDestruction(f.input.id, 1, context());
      const row = await loadDestruction(f.input.id);
      expect(row).toMatchObject({ status: "failed", error: "PURGE_HELD" });
      expect(row!.results.map((item) => item.state)).toEqual(["done", "failed", "pending"]);
      expect(calls).toBe(2);
      expect((await releaseHold(f.id, holdId, { reason: "Review completed" }, caller)).ok).toBe(true);
      await retryDestruction(f.id, f.input.id, caller);
      await runDestruction(f.input.id, 2, context());
      expect((await loadDestruction(f.input.id))!.status).toBe("done");
      expect(calls).toBe(4);
    } finally {
      observed.mockRestore();
    }
  });

  jobTest(
    "current standing and Manage are rechecked after confirmation, and another manager can cancel but cannot impersonate retry",
    async () => {
      const f = await fixture();
      await grantBaseAccess({ baseId: f.id, principal: { type: "user", userId: ben.id }, permission: "admin", caller });
      await createDestruction(f.id, f.input, caller);
      await sql`UPDATE auth.access SET permission='read' WHERE id IN (SELECT access_id FROM grids.base_access WHERE base_id=${f.id}::uuid) AND user_id=${anna.id}::uuid`;
      await runDestruction(f.input.id, 1, context());
      expect(await loadDestruction(f.input.id)).toMatchObject({ status: "failed", error: "FORBIDDEN" });
      expect(await getDestruction(f.id, f.input.id, caller)).toMatchObject({ ok: false, error: { status: 403 } });
      expect(await cancelDestruction(f.id, f.input.id, other)).toMatchObject({ ok: true, data: { status: "cancelled" } });
      expect(await retryDestruction(f.id, f.input.id, other)).toMatchObject({ ok: false, error: { status: 403 } });
      expect(await f.base.getTrashed("entry", 1)).not.toBeNull();
    },
  );

  jobTest("revoking Manage after one success stops later items and keeps the completed result visible", async () => {
    const f = await fixture(3);
    await grantBaseAccess({ baseId: f.id, principal: { type: "user", userId: ben.id }, permission: "admin", caller });
    const original = records.purgeRecord;
    let calls = 0;
    const revoke = spyOn(records, "purgeRecord").mockImplementation(async (...args) => {
      const result = await original(...args);
      if (++calls === 1)
        await sql`UPDATE auth.access SET permission='read' WHERE id IN (SELECT access_id FROM grids.base_access WHERE base_id=${f.id}::uuid) AND user_id=${anna.id}::uuid`;
      return result;
    });
    try {
      await createDestruction(f.id, f.input, caller);
      await runDestruction(f.input.id, 1, context());
      expect(calls).toBe(2);
      expect(await getDestruction(f.id, f.input.id, caller)).toMatchObject({ ok: false, error: { status: 403 } });
      expect(await getDestruction(f.id, f.input.id, other)).toMatchObject({
        ok: true,
        data: { status: "failed", items: [{ state: "done" }, { state: "failed", error: { status: 403 } }, { state: "pending" }] },
      });
      expect(await f.base.getTrashed("entry", 1)).toBeNull();
      expect(await f.base.getTrashed("entry", 2)).not.toBeNull();
      expect(await f.base.getTrashed("entry", 3)).not.toBeNull();
    } finally {
      revoke.mockRestore();
    }
  });

  jobTest("cancellation fences queued deliveries and an old external envelope; a late older fence never lowers it", async () => {
    const f = await fixture();
    await createDestruction(f.id, f.input, caller);
    await advanceDestructionFence(f.base.store, { id: f.input.id, fence: 1 });
    // Simulate an already-admitted envelope at fence 1, then a later cancellation epoch.
    await sql`UPDATE grids.destruction_jobs SET fence=1 WHERE id=${f.input.id}::uuid`;
    expect(await cancelDestruction(f.id, f.input.id, caller)).toMatchObject({ ok: true, data: { status: "cancelled" } });
    await advanceDestructionFence(f.base.store, { id: f.input.id, fence: 1 });
    await expect(
      f.base.purge({ id: `account:${anna.id}` }, "entry", 1, {
        expectRevision: f.input.items[0]!.revision,
        destruction: { id: f.input.id, fence: 1 },
      }),
    ).rejects.toBeInstanceOf(GridsDbError);
    await runDestruction(f.input.id, 1, context());
    expect(await f.base.getTrashed("entry", 1)).not.toBeNull();
    expect((await f.base.store.query("SELECT value FROM grids_meta WHERE key=?", [`destruction:${f.input.id}`]))[0]!.value).toBe("2");
    await retryDestruction(f.id, f.input.id, caller);
    await runDestruction(f.input.id, 1, context());
    expect(await f.base.getTrashed("entry", 1)).not.toBeNull();
    await runDestruction(f.input.id, 2, context());
    expect((await loadDestruction(f.input.id))!.status).toBe("done");
  });

  jobTest("a crash after SQLite completion stays unknown and retries by the existing purge intent", async () => {
    const f = await fixture();
    const original = records.purgeRecord;
    const failed = spyOn(records, "purgeRecord").mockImplementation(async (...args) => {
      await original(...args);
      throw new Error("Lost worker completion");
    });
    try {
      await createDestruction(f.id, f.input, caller);
      await runDestruction(f.input.id, 1, context());
      expect(await loadDestruction(f.input.id)).toMatchObject({
        status: "failed",
        error: "step_unknown",
        results: [{ state: "unknown" }, { state: "pending" }],
      });
    } finally {
      failed.mockRestore();
    }
    expect(await f.base.getTrashed("entry", 1)).toBeNull();
    const sync = getProcessSync();
    unbindProcessSync();
    try {
      expect(await retryDestruction(f.id, f.input.id, caller)).toMatchObject({
        ok: true,
        data: { status: "failed", error: "queue_unavailable", items: [{ state: "unknown" }, { state: "pending" }] },
      });
      expect(await cancelDestruction(f.id, f.input.id, caller)).toMatchObject({
        ok: true,
        data: { status: "cancelled", items: [{ state: "unknown" }, { state: "pending" }] },
      });
    } finally {
      bindProcessSync(sync);
    }
    await grantBaseAccess({ baseId: f.id, principal: { type: "user", userId: ben.id }, permission: "admin", caller });
    await retryDestruction(f.id, f.input.id, caller);
    await sql`UPDATE auth.access SET permission='read' WHERE id IN (SELECT access_id FROM grids.base_access WHERE base_id=${f.id}::uuid) AND user_id=${anna.id}::uuid`;
    await runDestruction(f.input.id, 3, context());
    expect(await getDestruction(f.id, f.input.id, other)).toMatchObject({
      ok: true,
      data: { status: "failed", items: [{ state: "unknown", error: { status: 403 } }, { state: "pending" }] },
    });
    expect(await cancelDestruction(f.id, f.input.id, other)).toMatchObject({
      ok: true,
      data: { status: "cancelled", items: [{ state: "unknown" }, { state: "pending" }] },
    });
    expect(await f.base.getTrashed("entry", 2)).not.toBeNull();
    await sql`UPDATE auth.access SET permission='admin' WHERE id IN (SELECT access_id FROM grids.base_access WHERE base_id=${f.id}::uuid) AND user_id=${anna.id}::uuid`;
    await retryDestruction(f.id, f.input.id, caller);
    await runDestruction(f.input.id, 4, context());
    expect((await loadDestruction(f.input.id))!.status).toBe("done");
    expect(await sql`SELECT * FROM grids.record_purges WHERE base_id=${f.id}::uuid`).toHaveLength(2);
  });

  jobTest(
    "an exhausted worker preserves a committed removal when its failure checkpoint cannot be saved",
    async () => {
      const f = await fixture(3);
      const original = records.purgeRecord;
      let calls = 0;
      const broken = spyOn(records, "purgeRecord").mockImplementation(async (...args) => {
        const result = await original(...args);
        if (++calls === 1) return result;
        // The effect committed. Lose its worker checkpoint and reject later claim renewals, so NATS exhausts this delivery.
        await sql`UPDATE grids.destruction_jobs SET heartbeat_at=clock_timestamp()-${DESTRUCTION_LEASE_MS + 1}*interval '1 millisecond'
        WHERE id=${f.input.id}::uuid`;
        await sql`CREATE FUNCTION grids.reject_destruction_checkpoint() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'injected worker checkpoint failure'; END $$`.simple();
        await sql`CREATE TRIGGER reject_destruction_checkpoint BEFORE UPDATE ON grids.destruction_jobs FOR EACH ROW
        WHEN (NEW.error='step_unknown' OR NEW.status='running' AND NEW.heartbeat_at>OLD.heartbeat_at)
        EXECUTE FUNCTION grids.reject_destruction_checkpoint()`.simple();
        throw new Error("Lost storage completion and worker checkpoint");
      });
      try {
        await startV2Destructions();
        await createDestruction(f.id, f.input, caller);
        expect(await done(f.input.id)).toMatchObject({
          status: "failed",
          error: "worker_stopped",
          results: [{ state: "done" }, { state: "unknown" }, { state: "pending" }],
        });
        expect(calls).toBe(2);
        expect(await f.base.getTrashed("entry", 1)).toBeNull();
        expect(await f.base.getTrashed("entry", 2)).toBeNull();
        expect(await f.base.getTrashed("entry", 3)).not.toBeNull();
        const receipts = await sql<
          { completed_at: Date | null }[]
        >`SELECT completed_at FROM grids.record_purges WHERE base_id=${f.id}::uuid`;
        expect(receipts).toHaveLength(2);
        expect(receipts.every((receipt) => receipt.completed_at)).toBe(true);
      } finally {
        await stopV2Destructions();
        await sql`DROP TRIGGER IF EXISTS reject_destruction_checkpoint ON grids.destruction_jobs`.simple();
        await sql`DROP FUNCTION IF EXISTS grids.reject_destruction_checkpoint()`.simple();
        broken.mockRestore();
      }
      const sync = getProcessSync();
      unbindProcessSync();
      try {
        expect(await retryDestruction(f.id, f.input.id, caller)).toMatchObject({
          ok: true,
          data: { status: "failed", error: "queue_unavailable", items: [{ state: "done" }, { state: "unknown" }, { state: "pending" }] },
        });
        expect(await cancelDestruction(f.id, f.input.id, caller)).toMatchObject({
          ok: true,
          data: { status: "cancelled", items: [{ state: "done" }, { state: "unknown" }, { state: "pending" }] },
        });
      } finally {
        bindProcessSync(sync);
      }
      await retryDestruction(f.id, f.input.id, caller);
      await runDestruction(f.input.id, 3, context());
      expect(await loadDestruction(f.input.id)).toMatchObject({ status: "done" });
    },
    30_000,
  );

  jobTest("retry conservatively normalizes an unfinished terminal checkpoint before queue failure or cancellation", async () => {
    const f = await fixture(1);
    await createDestruction(f.id, f.input, caller);
    await sql`UPDATE grids.destruction_jobs SET status='failed',error='worker_stopped',
      results=jsonb_set(results,'{0,state}','"running"'::jsonb) WHERE id=${f.input.id}::uuid`;
    const sync = getProcessSync();
    unbindProcessSync();
    try {
      expect(await retryDestruction(f.id, f.input.id, caller)).toMatchObject({
        ok: true,
        data: { status: "failed", error: "queue_unavailable", items: [{ state: "unknown" }] },
      });
      expect(await cancelDestruction(f.id, f.input.id, caller)).toMatchObject({
        ok: true,
        data: { status: "cancelled", items: [{ state: "unknown" }] },
      });
    } finally {
      bindProcessSync(sync);
    }
  });

  jobTest("an unavailable queue conservatively terminates an orphaned in-flight checkpoint", async () => {
    const f = await fixture(1);
    await createDestruction(f.id, f.input, caller);
    await sql`UPDATE grids.destruction_jobs SET dispatched_at=NULL,
      results=jsonb_set(results,'{0,state}','"running"'::jsonb) WHERE id=${f.input.id}::uuid`;
    const sync = getProcessSync();
    unbindProcessSync();
    try {
      await submitDestruction(f.input.id);
      expect(await loadDestruction(f.input.id)).toMatchObject({
        status: "failed",
        error: "queue_unavailable",
        results: [{ state: "unknown" }],
      });
    } finally {
      bindProcessSync(sync);
    }
    expect(await cancelDestruction(f.id, f.input.id, caller)).toMatchObject({
      ok: true,
      data: { status: "cancelled", items: [{ state: "unknown" }] },
    });
  });

  jobTest("cancelling an older failed job returns a conflict while a queued or running job owns the base", async () => {
    for (const active of ["queued", "running"]) {
      const f = await fixture(1);
      const sync = getProcessSync();
      unbindProcessSync();
      try {
        expect(await createDestruction(f.id, f.input, caller)).toMatchObject({ ok: true, data: { status: "failed" } });
      } finally {
        bindProcessSync(sync);
      }
      const next = { ...f.input, id: testUuid() };
      await createDestruction(f.id, next, caller);
      let release = () => {};
      let entered = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const accepted = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const original = records.purgeRecord;
      const paused = spyOn(records, "purgeRecord").mockImplementation(async (...args) => {
        entered();
        await gate;
        return original(...args);
      });
      let running: Promise<void> | undefined;
      try {
        if (active === "running") {
          running = runDestruction(next.id, 1, context());
          await accepted;
        }
        expect(await cancelDestruction(f.id, f.input.id, caller)).toMatchObject({ ok: false, error: { status: 409 } });
        expect(await loadDestruction(next.id)).toMatchObject({ status: active });
        expect(await loadDestruction(f.input.id)).toMatchObject({ status: "failed", error: "queue_unavailable" });
        expect(
          await sql`SELECT id FROM audit.events WHERE action='grids.destruction.cancel' AND metadata->>'jobId'=${f.input.id}`,
        ).toHaveLength(0);
      } finally {
        release();
        await running;
        paused.mockRestore();
        await cancelDestruction(f.id, next.id, caller);
      }
      expect(await cancelDestruction(f.id, f.input.id, caller)).toMatchObject({ ok: true, data: { status: "cancelled" } });
    }
  });

  jobTest("taking over an unfinished stale step keeps its outcome unknown after a later refusal", async () => {
    const f = await fixture(1);
    await grantBaseAccess({ baseId: f.id, principal: { type: "user", userId: ben.id }, permission: "admin", caller });
    await createDestruction(f.id, f.input, caller);
    await sql`UPDATE grids.destruction_jobs SET status='running',
      results=jsonb_set(results,'{0,state}','"running"'::jsonb),
      heartbeat_at=clock_timestamp()-${DESTRUCTION_LEASE_MS + 1}*interval '1 millisecond' WHERE id=${f.input.id}::uuid`;
    await sql`UPDATE auth.access SET permission='read' WHERE id IN (SELECT access_id FROM grids.base_access WHERE base_id=${f.id}::uuid) AND user_id=${anna.id}::uuid`;
    await runDestruction(f.input.id, 1, context());
    expect(await getDestruction(f.id, f.input.id, other)).toMatchObject({
      ok: true,
      data: { status: "failed", items: [{ state: "unknown", error: { status: 403 } }] },
    });
    expect(await f.base.getTrashed("entry", 1)).not.toBeNull();
  });

  jobTest("stale claims recover with a newer fence and recovery is bounded", async () => {
    const f = await fixture(1);
    await createDestruction(f.id, f.input, caller);
    await sql`UPDATE grids.destruction_jobs SET status='running',fence=1,results=jsonb_set(results,'{0,state}','"running"'::jsonb),heartbeat_at=clock_timestamp()-${DESTRUCTION_LEASE_MS + 1}*interval '1 millisecond' WHERE id=${f.input.id}::uuid`;
    await reconcileDestructions();
    const queued = await loadDestruction(f.input.id);
    expect(queued).toMatchObject({ status: "queued", recoveries: 1, results: [{ state: "unknown" }] });
    expect(Number(queued!.fence)).toBeGreaterThan(1);
    await runDestruction(f.input.id, 1, context());
    expect((await loadDestruction(f.input.id))!.status).toBe("done");
    const stalled = await fixture(1);
    await createDestruction(stalled.id, stalled.input, caller);
    await sql`UPDATE grids.destruction_jobs SET status='running',recoveries=2,results=jsonb_set(results,'{0,state}','"running"'::jsonb),heartbeat_at=clock_timestamp()-${DESTRUCTION_LEASE_MS + 1}*interval '1 millisecond'
      WHERE id=${stalled.input.id}::uuid`;
    await reconcileDestructions();
    expect(await loadDestruction(stalled.input.id)).toMatchObject({
      status: "failed",
      error: "claim_lost",
      recoveries: 3,
      results: [{ state: "unknown" }],
    });
    await runDestruction(stalled.input.id, 1, context());
    expect(await stalled.base.getTrashed("entry", 1)).not.toBeNull();
  });

  jobTest("credential ceilings, delegated actors and current service-account standing survive queueing", async () => {
    const f = await fixture(1);
    const account = await serviceAccounts.createUserDelegated({ name: "Fixture delegate", delegatedUserId: anna.id });
    if (!account.ok) throw new Error(account.error.message);
    const delegated: BaseCaller = {
      actor: { kind: "service_account", serviceAccount: account.data, delegatedUser: anna, scopes: ["admin"] },
      accessSubject: { type: "user", userId: anna.id, delegatedByServiceAccountId: account.data.id },
    };
    expect((await createDestruction(f.id, f.input, delegated)).ok).toBe(true);
    await sql`UPDATE auth.service_accounts SET status='disabled' WHERE id=${account.data.id}::uuid`;
    await runDestruction(f.input.id, 1, context());
    expect(await loadDestruction(f.input.id)).toMatchObject({ status: "failed", error: "FORBIDDEN" });
    expect(await f.base.getTrashed("entry", 1)).not.toBeNull();
    await sql`UPDATE auth.service_accounts SET status='active' WHERE id=${account.data.id}::uuid`;
    await retryDestruction(f.id, f.input.id, delegated);
    await runDestruction(f.input.id, 2, context());
    const [receipt] = await sql`SELECT started_by FROM grids.record_purges WHERE base_id=${f.id}::uuid`;
    expect(receipt!.started_by).toBe(`service_account:${account.data.id}`);
  });

  jobTest("cancellation waits for an accepted step, then prevents later items and settles an external fence", async () => {
    const f = await fixture(2);
    await createDestruction(f.id, f.input, caller);
    const original = GridsBase.prototype.purge;
    let release = () => {};
    let entered = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const accepted = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const paused = spyOn(GridsBase.prototype, "purge").mockImplementation(async function (this: GridsBase, ...args) {
      entered();
      await gate;
      return original.apply(this, args);
    });
    const running = runDestruction(f.input.id, 1, context());
    let cancelling: ReturnType<typeof cancelDestruction> | undefined;
    try {
      await accepted;
      cancelling = cancelDestruction(f.id, f.input.id, caller);
      await Bun.sleep(30);
      release();
      const result = await cancelling;
      expect(result).toMatchObject({ ok: true, data: { status: "cancelled" } });
      await running;
      expect(await f.base.getTrashed("entry", 1)).toBeNull();
      expect(await f.base.getTrashed("entry", 2)).not.toBeNull();
      expect((await loadDestruction(f.input.id))!.results[1]!.state).not.toBe("done");
    } finally {
      release();
      await Promise.allSettled([running, ...(cancelling ? [cancelling] : [])]);
      paused.mockRestore();
    }
  });

  jobTest("an unavailable external cancellation remains visibly unresolved and can be repeated after base trash", async () => {
    const f = await fixture(1);
    await createDestruction(f.id, f.input, caller);
    const unavailable = spyOn(PlatformHost.prototype, "open").mockRejectedValue(new GridsDbError("Storage unavailable", "unavailable"));
    try {
      expect(await cancelDestruction(f.id, f.input.id, caller)).toMatchObject({
        ok: true,
        data: { status: "cancelling", error: "cancellation_unknown" },
      });
      expect(await retryDestruction(f.id, f.input.id, caller)).toMatchObject({ ok: false, error: { status: 409 } });
    } finally {
      unavailable.mockRestore();
    }
    expect((await deleteBase(f.id, caller)).ok).toBe(true);
    expect(await getDestruction(f.id, f.input.id, caller)).toMatchObject({ ok: true, data: { status: "cancelling" } });
    expect(await cancelDestruction(f.id, f.input.id, caller)).toMatchObject({ ok: true, data: { status: "cancelled" } });
  });

  jobTest("an orderly worker abort preserves completed items and resumes the same attempt", async () => {
    const f = await fixture(2);
    await createDestruction(f.id, f.input, caller);
    const stop = new AbortController();
    const original = records.purgeRecord;
    const abort = spyOn(records, "purgeRecord").mockImplementation(async (...args) => {
      const result = await original(...args);
      stop.abort(new Error("Worker draining"));
      return result;
    });
    try {
      await expect(runDestruction(f.input.id, 1, context(stop.signal))).rejects.toThrow("Worker draining");
      expect(await loadDestruction(f.input.id)).toMatchObject({ status: "queued", results: [{ state: "done" }, { state: "pending" }] });
    } finally {
      abort.mockRestore();
    }
    await runDestruction(f.input.id, 1, context());
    expect((await loadDestruction(f.input.id))!.status).toBe("done");
  });

  jobTest("cancellation settles queued and failed jobs after restore, without fencing the new generation", async () => {
    for (const failed of [false, true]) {
      const f = await fixture(1);
      const tables = f.base.schema.tables;
      await applySchema(
        f.base,
        { id: `account:${anna.id}` },
        { version: 3, tables: [...tables, { name: "spare", label: "Spare", fields: [], rules: {} }] },
        { expectVersion: 2, backupName: "before-spare" },
      );
      await applySchema(
        f.base,
        { id: `account:${anna.id}` },
        { version: 4, tables },
        { expectVersion: 3, backupName: "before-job-restore" },
      );
      const sync = getProcessSync();
      if (failed) unbindProcessSync();
      try {
        expect(await createDestruction(f.id, f.input, caller)).toMatchObject({
          ok: true,
          data: { status: failed ? "failed" : "queued" },
        });
      } finally {
        if (failed) bindProcessSync(sync);
      }
      expect(await restoreBackup(f.id, { version: 4, before: 4 }, caller)).toMatchObject({ ok: true });
      const opening = spyOn(PlatformHost.prototype, "open");
      try {
        expect(await cancelDestruction(f.id, f.input.id, caller)).toMatchObject({ ok: true, data: { status: "cancelled" } });
        expect(opening).not.toHaveBeenCalled();
      } finally {
        opening.mockRestore();
      }
      // Retired generation rejects an envelope admitted before the directory switch.
      await expect(
        f.base.purge({ id: `account:${anna.id}` }, "entry", 1, {
          expectRevision: f.input.items[0]!.revision,
        }),
      ).rejects.toBeInstanceOf(GridsDbError);
      const next = { ...f.input, id: testUuid(), generation: 1 };
      expect(await createDestruction(f.id, next, caller)).toMatchObject({ ok: true, data: { status: "queued" } });
      await cancelDestruction(f.id, next.id, caller);
    }
  });

  jobTest("recovery settles cancellation after base removal and preserves uncertain items", async () => {
    const f = await fixture(1);
    await createDestruction(f.id, f.input, caller);
    await sql`UPDATE grids.destruction_jobs SET status='cancelling',
      results=jsonb_set(results,'{0,state}','"running"'::jsonb) WHERE id=${f.input.id}::uuid`;
    await sql`DELETE FROM grids.bases WHERE id=${f.id}::uuid`;
    await reconcileDestructions();
    expect(await loadDestruction(f.input.id)).toMatchObject({ status: "cancelled", results: [{ state: "unknown" }] });
  });

  jobTest("an orderly stop at the recovery limit fails visibly and can be retried", async () => {
    const f = await fixture(2);
    await createDestruction(f.id, f.input, caller);
    await sql`UPDATE grids.destruction_jobs SET status='running',recoveries=2,
      heartbeat_at=clock_timestamp()-${DESTRUCTION_LEASE_MS + 1}*interval '1 millisecond' WHERE id=${f.input.id}::uuid`;
    const stop = new AbortController();
    const original = records.purgeRecord;
    const abort = spyOn(records, "purgeRecord").mockImplementation(async (...args) => {
      const result = await original(...args);
      stop.abort(new Error("Worker draining at recovery limit"));
      return result;
    });
    try {
      await expect(runDestruction(f.input.id, 1, context(stop.signal))).rejects.toThrow("Worker draining at recovery limit");
      expect(await loadDestruction(f.input.id)).toMatchObject({
        status: "failed",
        error: "claim_lost",
        recoveries: 3,
        results: [{ state: "done" }, { state: "pending" }],
      });
    } finally {
      abort.mockRestore();
    }
    expect(await retryDestruction(f.id, f.input.id, caller)).toMatchObject({ ok: true, data: { status: "queued", attempt: 2 } });
    await runDestruction(f.input.id, 2, context());
    expect(await loadDestruction(f.input.id)).toMatchObject({ status: "done" });
  });

  jobTest("recovery reads one indexed page independently of completed history", async () => {
    const meter = await meterSql();
    try {
      const statements = await meter.during(async () => reconcileDestructions());
      // Earlier jobs are terminal; cancellation and stale claims are covered by their own tests.
      expect(statements).toHaveLength(1);
      expect(statements[0]).toContain("SELECT * FROM grids.destruction_jobs");
    } finally {
      await meter.close();
    }
  });

  jobTest(
    "an independent heartbeat renews PG and NATS while a storage step is waiting",
    async () => {
      const f = await fixture(1);
      await createDestruction(f.id, f.input, caller);
      const original = GridsBase.prototype.purge;
      let release = () => {};
      let entered = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const accepted = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const paused = spyOn(GridsBase.prototype, "purge").mockImplementation(async function (this: GridsBase, ...args) {
        entered();
        await gate;
        return original.apply(this, args);
      });
      let pulsed = () => {};
      const heartbeat = new Promise<void>((resolve) => {
        pulsed = resolve;
      });
      const running = runDestruction(f.input.id, 1, {
        ...context(),
        heartbeat: async () => {
          pulsed();
        },
      });
      try {
        await accepted;
        const before = (await loadDestruction(f.input.id))!.heartbeat_at;
        const timeout = AbortSignal.timeout(DESTRUCTION_LEASE_MS / 3 + 5000);
        await Promise.race([
          heartbeat,
          new Promise<never>((_resolve, reject) => timeout.addEventListener("abort", () => reject(timeout.reason), { once: true })),
        ]);
        const after = await loadDestruction(f.input.id);
        expect(after!.status).toBe("running");
        expect(after!.heartbeat_at.getTime()).toBeGreaterThan(before.getTime());
        release();
        await running;
        expect((await loadDestruction(f.input.id))!.status).toBe("done");
      } finally {
        release();
        await running;
        paused.mockRestore();
      }
    },
    DESTRUCTION_LEASE_MS / 3 + 15_000,
  );

  jobTest("status polling has two statements for either one or twenty items and routes keep the result schema", async () => {
    for (const count of [1, 20]) {
      const f = await fixture(count);
      await createDestruction(f.id, f.input, caller);
      const meter = await meterSql();
      try {
        const statements = await meter.during(async () => expect((await getDestruction(f.id, f.input.id, caller)).ok).toBe(true));
        expect(statements).toHaveLength(2);
      } finally {
        await meter.close();
      }
      const router = new Hono<AuthContext>()
        .use("*", async (c, next) => {
          c.set("actor", caller.actor);
          c.set("accessSubject", caller.accessSubject);
          await next();
        })
        .route("/bases/:id/retention", api);
      const response = await router.request(`/bases/${f.id}/retention/jobs/${f.input.id}`);
      expect(response.status).toBe(200);
      expect(DestructionSchema.safeParse(await response.json()).success).toBe(true);
      await cancelDestruction(f.id, f.input.id, caller);
    }
  });
});
