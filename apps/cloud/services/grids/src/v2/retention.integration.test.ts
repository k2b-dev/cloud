import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setSystemTime, spyOn } from "bun:test";
import { sql } from "@k2b/cloud";
import { ServiceAccountSchema, type User } from "@k2b/cloud/contracts";
import { createAppEventTestHarness } from "@k2b/cloud/events/testing";
import { audit } from "@k2b/cloud/services";
import { connectRsql, RsqlTransportError } from "@k2b/cloud/services/rsql";
import { invalidateSettingsCache, writeKey } from "@k2b/cloud/services/settings/store";
import { fail, ok } from "@k2b/stdlib";
import { SQL } from "bun";
import { Hono } from "hono";
import { z } from "zod";
import { withPersonalApiKey } from "../../../../../../scripts/fixtures/admin-oauth";
import { uniqueCallerAddress } from "../../../../../../scripts/fixtures/caller-address";
import { bindProcessApplicationId, clearProcessApplicationId } from "../../../../../../scripts/fixtures/platform";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import {
  initializeTestPlatform,
  requireInfraUrl,
  testFor,
  testInfra,
  useMigratedDatabase,
} from "../../../../../../scripts/fixtures/test-infra";
import { createV2AdminApi } from "../api/v2-admin";
import v2BasesApi from "../api/v2-bases";
import v2TrashApi from "../api/v2-trash";
import { gridsCapabilities } from "../capabilities";
import { app } from "../config";
import { eraseAuditImages } from "../engine/audit-erasure";
import { auditImageInventory } from "../engine/audit-images";
import { GridsBase } from "../engine/base";
import { schemaGuard } from "../engine/ddl";
import { frozenClock } from "../engine/engine.test-fixture";
import { applySchema, currentBackup } from "../engine/schema-change";
import { GridsDbError } from "../engine/store";
import * as lifetimes from "../engine/table-lifetimes";
import { activeTableIdentity, tableLifetimes } from "../engine/table-lifetimes";
import { testUuid } from "../integration-test-utils";
import { type BaseCaller, grantBaseAccess, updateBaseAccess } from "./access";
import { testCaller, testIdentity } from "./access.test-fixture";
import { eraseConfirmedAuditImages } from "./audit-erasure";
import {
  cleanBaseBackups,
  createBase,
  deleteBase,
  getBase,
  getBaseBackupUsage,
  getTrashedBase,
  openBase,
  purgeBase,
  restoreBackup,
  restoreTrashedBase,
} from "./bases";
import { publishStoreChanges } from "./change-delivery";
import {
  beginAuditDestruction,
  cancelPendingAuditDestruction,
  checkDestructionRestore,
  prepareAuditDestruction,
  reconcileAuditDestruction,
} from "./destruction-state";
import * as peopleModule from "./people";
import { BASE_OBJECTS_MAX, GRIDS_RSQL_BUDGETS, PlatformHost } from "./platform-store";
import { readChanges } from "./record-views";
import { createRecord, deleteRecord, getTrashedRecord, purgeRecord, recordHistory, restoreRecord } from "./records";
import {
  createHold,
  getRetentionPolicy,
  listHolds,
  listRetentionPolicies,
  readTableRetention,
  releaseHold,
  retentionSummary,
  setRetentionPolicy,
} from "./retention";
import { EXPIRED_COUNT_CAP, type ExpiredRecord, ExpiredRecordSchema, HoldSchema, type RetentionPolicyInput } from "./retention-contracts";
import {
  installRetentionGuards,
  retentionBackupHoldGuard,
  retentionBasePurgeGuard,
  retentionPurgeGuard,
  retentionSchemaHoldGuard,
} from "./retention-guard";
import { destroyReviewedRecords, listExpiredRecords } from "./retention-review";
import { defineRetentionSchema } from "./retention-schema";
import { addTable, changeFields, removeTable } from "./tables";
import { installPurgeGuard, installRecordPurgeGuard, installSchemaHoldGuard } from "./trash-contracts";

const retentionTest = testFor("database", "valkey", "rsql");
const person = (name: string): User => ({
  id: testUuid(),
  uid: `retention-${name}`,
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
const callerOf = (user: User): BaseCaller =>
  testIdentity({ actor: { kind: "user", user }, accessSubject: { type: "user", userId: user.id } });
const holdInput = () => ({ id: testUuid(), scope: { type: "base" as const }, reason: "Preserve the case" });

describe("Grids v2 retention foundations", () => {
  const anna = person("Anna"),
    ben = person("Ben"),
    outsider = person("Other");
  const caller = callerOf(anna);
  let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;
  const bases: string[] = [];

  beforeEach(() => {
    installSchemaHoldGuard(retentionSchemaHoldGuard);
    installPurgeGuard(retentionBackupHoldGuard);
  });
  afterEach(() => {
    setSystemTime();
    installSchemaHoldGuard();
    installPurgeGuard();
    installRecordPurgeGuard();
  });

  beforeAll(async () => {
    if (!testInfra.database || !testInfra.valkey || !testInfra.rsql) return;
    database = await useMigratedDatabase("grids_v2_retention");
    await initializeTestPlatform("grids");
    clearProcessApplicationId();
    bindProcessApplicationId("grids");
    createAppEventTestHarness("grids", gridsCapabilities);
    const url = new URL(requireInfraUrl("rsql"));
    await writeKey("rsql.url", url.toString().replace(/\/+$/, ""));
    await writeKey("rsql.api_token", process.env.RSQL_API_TOKEN ?? "cloud-code-test-token");
    await writeKey("rsql.allowed_targets", [url.hostname]);
    await invalidateSettingsCache(["rsql.url", "rsql.api_token", "rsql.allowed_targets"]);
    for (const user of [anna, ben, outsider])
      await sql`INSERT INTO auth.users(id,uid,provider,profile,display_name) VALUES(${user.id}::uuid,${user.uid},'local','user',${user.displayName})`;
  }, 120_000);
  afterAll(async () => {
    if (database) for (const id of bases) await deleteBase(id, caller).catch(() => undefined);
    clearProcessApplicationId();
    await database?.drop();
    // Removing all fixture bases can outlast the default hook timeout. As in rules and trash,
    // finish cleanup before the next suite binds the process-wide application identity.
  }, 120_000);

  const fixture = async () => {
    const made = await createBase({ name: "Retention fixture" }, caller);
    if (!made.ok) throw new Error(made.error.message);
    bases.push(made.data.id);
    const opened = await openBase(made.data.id, caller, "admin");
    if (!opened.ok) throw new Error(opened.error.message);
    const engine = new GridsBase(opened.data.store, opened.data.schema, frozenClock());
    await applySchema(
      engine,
      { id: `account:${anna.id}` },
      {
        version: 2,
        tables: ["entry", "other", "third"].map((name) => ({
          name,
          label: name,
          fields: [{ name: "body", type: "text" }],
          rules: {},
        })),
      },
      { expectVersion: 1, backupName: "retention-fixture" },
    );
    identities.set(made.data.id, new Map((await tableLifetimes(engine.store)).entries.map((table) => [table.name, table.id])));
    return made.data.id;
  };
  const identities = new Map<string, Map<string, string>>();
  const identity = (baseId: string, table: string) => identities.get(baseId.toLowerCase())?.get(table) ?? testUuid();
  const getPolicy = (baseId: string, table: string, caller: BaseCaller) => getRetentionPolicy(baseId, identity(baseId, table), caller);
  const setPolicy = (baseId: string, table: string, input: Omit<RetentionPolicyInput, "tableId">, caller: BaseCaller) =>
    setRetentionPolicy(baseId, table, { ...input, tableId: identity(baseId, table) }, caller);

  const destructionFixture = async () => {
    setSystemTime(new Date("2026-12-10T12:00:00.000Z"));
    const id = await fixture();
    const opened = await openBase(id, caller, "admin");
    if (!opened.ok) throw new Error(opened.error.message);
    const engine = new GridsBase(opened.data.store, opened.data.schema, frozenClock());
    const record = await engine.insert({ id: `account:${anna.id}` }, "entry", { body: "Confirmed image content" });
    await engine.update({ id: `account:${anna.id}` }, "entry", record, { body: "Current image content" });
    expect((await removeTable(id, "third", { version: 2 }, caller)).ok).toBe(true);
    const page = await auditImageInventory(engine.store);
    const first = page.entries[0]!;
    return {
      id,
      engine,
      record,
      selection: {
        generation: 0,
        schemaVersion: 3,
        jobId: testUuid(),
        throughAuditId: page.throughAuditId,
        binding: page.binding,
        items: [{ auditId: first.auditId, tableId: first.tableId!, before: false, after: true }],
      },
    };
  };

  retentionTest("destruction state commits exact intent and audit together, with immutable replay and current Manage", async () => {
    const { id, selection } = await destructionFixture();
    const auditWrite = spyOn(audit, "record").mockRejectedValueOnce(new Error("confirmation audit unavailable"));
    try {
      await expect(prepareAuditDestruction(id, selection, caller)).rejects.toThrow("confirmation audit unavailable");
    } finally {
      auditWrite.mockRestore();
    }
    expect(await sql`SELECT 1 FROM grids.content_destructions WHERE base_id=${id}::uuid`).toHaveLength(0);
    expect(await prepareAuditDestruction(id, selection, caller)).toEqual(ok());
    const rows = () => sql`SELECT * FROM grids.content_destructions WHERE base_id=${id}::uuid`;
    const original = await rows();
    expect(original).toHaveLength(1);
    expect(original[0]).toMatchObject({ state: "pending", generation: 0, created_by: `account:${anna.id}`, destroyed_at: null });
    expect(JSON.stringify(original)).not.toContain("image content");
    expect(await prepareAuditDestruction(id, selection, caller)).toEqual(ok());
    expect(await rows()).toEqual(original);
    for (const changed of [
      { ...selection, generation: 1 },
      { ...selection, throughAuditId: selection.throughAuditId + 1 },
      { ...selection, items: [{ ...selection.items[0]!, before: true }] },
    ])
      expect(await prepareAuditDestruction(id, changed, caller)).toMatchObject({ ok: false, error: { status: 409 } });
    expect(await prepareAuditDestruction(id, selection, callerOf(outsider))).toMatchObject({ ok: false, error: { status: 404 } });
    const grant = await grantBaseAccess({ baseId: id, principal: { type: "user", userId: ben.id }, permission: "admin", caller });
    if (!grant.ok) throw new Error(grant.error.message);
    expect(await prepareAuditDestruction(id, selection, callerOf(ben))).toMatchObject({ ok: false, error: { status: 409 } });
    expect(await beginAuditDestruction(id, selection.jobId, callerOf(ben))).toMatchObject({ ok: false, error: { status: 409 } });
    const other = { ...selection, jobId: testUuid() };
    expect(await prepareAuditDestruction(id, other, callerOf(ben))).toEqual(ok());
    expect((await updateBaseAccess({ baseId: id, accessId: grant.data.id, permission: "read", caller })).ok).toBe(true);
    expect(await beginAuditDestruction(id, other.jobId, callerOf(ben))).toMatchObject({ ok: false, error: { status: 403 } });
    expect(await cancelPendingAuditDestruction(id, other.jobId, callerOf(ben))).toMatchObject({ ok: false, error: { status: 403 } });
    // A current manager can cancel a confirmation whose creator no longer has Manage.
    expect(await cancelPendingAuditDestruction(id, other.jobId, caller)).toEqual(ok());
    expect(await cancelPendingAuditDestruction(id, other.jobId, caller)).toEqual(ok());
    expect(await beginAuditDestruction(id, other.jobId, caller)).toMatchObject({ ok: false, error: { status: 409 } });
    expect(await sql`SELECT action FROM audit.events WHERE target_id=${id} AND action='grids.content_destruction.confirm'`).toHaveLength(2);
    expect(await sql`SELECT action FROM audit.events WHERE target_id=${id} AND action='grids.content_destruction.cancel'`).toHaveLength(1);
  });

  retentionTest("destruction state blocks restore before object access until a never-started confirmation is cancelled", async () => {
    const { id, selection } = await destructionFixture();
    expect(await prepareAuditDestruction(id, selection, caller)).toEqual(ok());
    expect(await eraseConfirmedAuditImages(id, selection, caller)).toMatchObject({
      ok: false,
      error: { code: "DESTRUCTION_INTENT_REQUIRED" },
    });
    const opening = spyOn(PlatformHost.prototype, "open");
    try {
      expect(await restoreBackup(id, { version: 3, before: 3 }, caller)).toMatchObject({
        ok: false,
        error: { code: "RESTORE_DESTRUCTION_PENDING", status: 409 },
      });
      expect(opening).not.toHaveBeenCalled();
    } finally {
      opening.mockRestore();
    }
    expect(await cancelPendingAuditDestruction(id, selection.jobId, caller)).toEqual(ok());
    expect(await restoreBackup(id, { version: 3, before: 3 }, caller)).toMatchObject({ ok: true, data: { schemaVersion: 4 } });
    const opened = await openBase(id, caller, "admin");
    if (!opened.ok) throw new Error(opened.error.message);
    expect((await GridsBase.open(opened.data.store, frozenClock())).schema.tables.map((table) => table.name)).toContain("third");
    expect(await sql<{ state: string }[]>`SELECT state FROM grids.content_destructions WHERE base_id=${id}::uuid`).toEqual([
      { state: "cancelled" },
    ]);
  });

  retentionTest("destruction state stays unknown after a lost completion, reconciles by receipt, and survives base removal", async () => {
    const { id, selection, engine, record } = await destructionFixture();
    expect((await setPolicy(id, "entry", { revision: 0, minimumDays: 1 }, caller)).ok).toBe(true);
    expect(await prepareAuditDestruction(id, selection, caller)).toEqual(ok());
    expect(await beginAuditDestruction(id, selection.jobId, caller)).toMatchObject({ ok: true });
    expect(await beginAuditDestruction(id, selection.jobId, caller)).toMatchObject({ ok: true });
    expect(await cancelPendingAuditDestruction(id, selection.jobId, caller)).toMatchObject({ ok: false, error: { status: 409 } });
    const originalAudit = audit.record.bind(audit);
    const completion = spyOn(audit, "record").mockImplementation((entry, tx) => {
      if (entry.action === "grids.content_destruction.images") throw new Error("completion answer lost");
      return originalAudit(entry, tx);
    });
    try {
      setSystemTime(new Date("2026-12-10T12:00:00.000Z"));
      await expect(eraseConfirmedAuditImages(id, selection, caller)).rejects.toThrow("completion answer lost");
    } finally {
      completion.mockRestore();
      setSystemTime();
    }
    expect((await engine.audit("entry", record))[0]!.after).toBeNull();
    expect(
      await sql<
        { state: string; destroyed_at: Date | null }[]
      >`SELECT state,destroyed_at FROM grids.content_destructions WHERE base_id=${id}::uuid`,
    ).toEqual([{ state: "unknown", destroyed_at: null }]);
    expect(await sql`SELECT 1 FROM audit.events WHERE target_id=${id} AND action='grids.content_destruction.images'`).toHaveLength(0);
    const opening = spyOn(PlatformHost.prototype, "open");
    try {
      expect(await restoreBackup(id, { version: 3, before: 3 }, caller)).toMatchObject({
        ok: false,
        error: { code: "RESTORE_DESTRUCTION_UNKNOWN" },
      });
      expect(opening).not.toHaveBeenCalled();
    } finally {
      opening.mockRestore();
    }
    const receipts = await engine.store.query("SELECT * FROM grids_audit_erasures");
    try {
      setSystemTime(new Date("2026-12-10T12:00:00.000Z"));
      expect(await eraseConfirmedAuditImages(id, selection, caller)).toEqual(ok());
      expect(await eraseConfirmedAuditImages(id, selection, caller)).toEqual(ok());
    } finally {
      setSystemTime();
    }
    expect(await engine.store.query("SELECT * FROM grids_audit_erasures")).toEqual(receipts);
    expect(
      await sql<
        { state: string; stamped: boolean }[]
      >`SELECT state,destroyed_at IS NOT NULL AS stamped FROM grids.content_destructions WHERE base_id=${id}::uuid`,
    ).toEqual([{ state: "destroyed", stamped: true }]);
    expect(await sql`SELECT 1 FROM audit.events WHERE target_id=${id} AND action='grids.content_destruction.images'`).toHaveLength(1);
    const noObjects = spyOn(PlatformHost.prototype, "open");
    try {
      expect(await restoreBackup(id, { version: 3, before: 3 }, caller)).toMatchObject({
        ok: false,
        error: { code: "RESTORE_CONTENT_DESTROYED" },
      });
      expect(noObjects).not.toHaveBeenCalled();
    } finally {
      noObjects.mockRestore();
    }
    await sql`DELETE FROM grids.bases WHERE id=${id}::uuid`;
    expect(await sql<{ state: string }[]>`SELECT state FROM grids.content_destructions WHERE base_id=${id}::uuid`).toEqual([
      { state: "destroyed" },
    ]);
  });

  retentionTest("destruction state restore check fails closed when unavailable and has one statement for any history size", async () => {
    const { id, selection } = await destructionFixture();
    const meter = await meterSql();
    try {
      for (const count of [0, 20]) {
        for (let index = 0; index < count; index++) {
          const cancelled = { ...selection, jobId: testUuid() };
          expect(await prepareAuditDestruction(id, cancelled, caller)).toEqual(ok());
          expect(await cancelPendingAuditDestruction(id, cancelled.jobId, caller)).toEqual(ok());
        }
        expect(
          await meter.during(async () => {
            expect(await checkDestructionRestore(id, sql)).toEqual(ok());
          }),
        ).toHaveLength(1);
      }
    } finally {
      await meter.close();
    }
    await sql`ALTER TABLE grids.content_destructions RENAME TO content_destructions_unavailable`;
    const opening = spyOn(PlatformHost.prototype, "open");
    try {
      expect(await restoreBackup(id, { version: 3, before: 3 }, caller)).toMatchObject({
        ok: false,
        error: { code: "DESTRUCTION_STATE_UNAVAILABLE", status: 503 },
      });
      expect(opening).not.toHaveBeenCalled();
    } finally {
      opening.mockRestore();
      await sql`ALTER TABLE grids.content_destructions_unavailable RENAME TO content_destructions`;
    }
    expect(await restoreBackup(id, { version: 3, before: 3 }, caller)).toMatchObject({ ok: true });
  });

  retentionTest("destruction state confirmation waits for restore and refuses its superseded generation", async () => {
    const { id, selection } = await destructionFixture();
    let restoringPid: number | undefined;
    installPurgeGuard(async (target, context) => {
      if (target.kind === "base" && target.baseId === id && target.operation === "backup_restore") {
        const [row] = await context.tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        restoringPid = row?.pid;
      }
      return retentionBackupHoldGuard(target, context);
    });
    const paused = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const restoring = restoreBackup(id, { version: 3, before: 3 }, caller, {
      started: async () => {
        paused.resolve();
        await resume.promise;
      },
    });
    let confirming: ReturnType<typeof prepareAuditDestruction> | undefined;
    try {
      await Promise.race([
        paused.promise,
        restoring.then(() => {
          throw new Error("Restore did not reach its probe");
        }),
      ]);
      expect(restoringPid).toBeNumber();
      let completed = false;
      confirming = prepareAuditDestruction(id, selection, caller).finally(() => {
        completed = true;
      });
      const end = AbortSignal.timeout(GRIDS_RSQL_BUDGETS.statementMs);
      let waiting = false;
      while (!completed && !waiting) {
        end.throwIfAborted();
        const [row] = await sql<{ waiting: boolean }[]>`SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock'
            AND ${restoringPid}=ANY(pg_blocking_pids(pid)) AND query LIKE '%grids.bases%FOR UPDATE%'
        ) AS waiting`;
        waiting = row?.waiting === true;
        if (!waiting) await Bun.sleep(20);
      }
      expect(waiting).toBe(true);
      expect(completed).toBe(false);
    } finally {
      resume.resolve();
      await Promise.allSettled([restoring, ...(confirming ? [confirming] : [])]);
    }
    expect(await restoring).toMatchObject({ ok: true, data: { schemaVersion: 4 } });
    expect(await confirming).toMatchObject({ ok: false, error: { status: 409 } });
    expect(await sql`SELECT 1 FROM grids.content_destructions WHERE base_id=${id}::uuid`).toHaveLength(0);
  });

  retentionTest("destruction state preflight keeps held and stale confirmations pending and cancellable", async () => {
    const { id, selection } = await destructionFixture();
    expect((await setPolicy(id, "entry", { revision: 0, minimumDays: 1 }, caller)).ok).toBe(true);
    expect(await prepareAuditDestruction(id, selection, caller)).toEqual(ok());
    const hold = holdInput();
    expect((await createHold(id, hold, caller)).ok).toBe(true);
    expect(await beginAuditDestruction(id, selection.jobId, caller)).toMatchObject({ ok: false, error: { code: "PURGE_HELD" } });
    expect((await releaseHold(id, hold.id, { reason: "Review finished" }, caller)).ok).toBe(true);
    expect((await addTable(id, { version: 3, name: "later" }, caller)).ok).toBe(true);
    expect(await beginAuditDestruction(id, selection.jobId, caller)).toMatchObject({ ok: false, error: { status: 409 } });
    expect(await sql<{ state: string }[]>`SELECT state FROM grids.content_destructions WHERE base_id=${id}::uuid`).toEqual([
      { state: "pending" },
    ]);
    expect(await cancelPendingAuditDestruction(id, selection.jobId, caller)).toEqual(ok());
  });

  retentionTest(
    "destruction state reconciliation records receipts after schema drift and creator revocation without destroying again",
    async () => {
      const { id, selection, engine } = await destructionFixture();
      const manager = callerOf(ben);
      const grant = await grantBaseAccess({ baseId: id, principal: { type: "user", userId: ben.id }, permission: "admin", caller });
      if (!grant.ok) throw new Error(grant.error.message);
      expect((await setPolicy(id, "entry", { revision: 0, minimumDays: 1 }, caller)).ok).toBe(true);
      expect(await prepareAuditDestruction(id, selection, manager)).toEqual(ok());
      expect(await beginAuditDestruction(id, selection.jobId, manager)).toMatchObject({ ok: true });
      const originalAudit = audit.record.bind(audit);
      const completion = spyOn(audit, "record").mockImplementation((entry, tx) => {
        if (entry.action === "grids.content_destruction.images") throw new Error("completion unavailable");
        return originalAudit(entry, tx);
      });
      try {
        setSystemTime(new Date("2026-12-10T12:00:00.000Z"));
        await expect(eraseConfirmedAuditImages(id, selection, manager)).rejects.toThrow("completion unavailable");
      } finally {
        completion.mockRestore();
        setSystemTime();
      }
      expect((await addTable(id, { version: 3, name: "later" }, caller)).ok).toBe(true);
      expect((await updateBaseAccess({ baseId: id, accessId: grant.data.id, permission: "read", caller })).ok).toBe(true);
      const hold = holdInput();
      expect(await createHold(id, hold, caller)).toMatchObject({ ok: false, error: { code: "PURGE_IN_PROGRESS" } });
      const before = await engine.store.query("SELECT * FROM grids_audit");
      const receipts = await engine.store.query("SELECT * FROM grids_audit_erasures");
      expect(await reconcileAuditDestruction(id, selection.jobId, manager)).toMatchObject({ ok: false, error: { status: 403 } });
      expect(await reconcileAuditDestruction(id, selection.jobId, caller)).toEqual(ok());
      expect(await reconcileAuditDestruction(id, selection.jobId, caller)).toEqual(ok());
      expect((await createHold(id, hold, caller)).ok).toBe(true);
      expect(await engine.store.query("SELECT * FROM grids_audit")).toEqual(before);
      expect(await engine.store.query("SELECT * FROM grids_audit_erasures")).toEqual(receipts);
      expect(
        await sql<
          { state: string; resolved_by: string }[]
        >`SELECT state,resolved_by FROM grids.content_destructions WHERE base_id=${id}::uuid`,
      ).toEqual([{ state: "destroyed", resolved_by: `account:${anna.id}` }]);
      expect(await sql`SELECT 1 FROM audit.events WHERE target_id=${id} AND action='grids.content_destruction.images'`).toHaveLength(1);
      expect(await restoreBackup(id, { version: 4, before: 3 }, caller)).toMatchObject({
        ok: false,
        error: { code: "RESTORE_CONTENT_DESTROYED" },
      });
    },
  );

  retentionTest(
    "destruction state reconciliation preserves ambiguity, but a newer schema with no receipts proves supersession",
    async () => {
      const { id, selection, engine } = await destructionFixture();
      expect((await setPolicy(id, "entry", { revision: 0, minimumDays: 1 }, caller)).ok).toBe(true);
      expect(await prepareAuditDestruction(id, selection, caller)).toEqual(ok());
      expect(await beginAuditDestruction(id, selection.jobId, caller)).toMatchObject({ ok: true });
      expect(await reconcileAuditDestruction(id, selection.jobId, caller)).toMatchObject({
        ok: false,
        error: { code: "DESTRUCTION_UNRESOLVED" },
      });
      expect(await restoreBackup(id, { version: 3, before: 3 }, caller)).toMatchObject({
        ok: false,
        error: { code: "RESTORE_DESTRUCTION_UNKNOWN" },
      });
      expect((await addTable(id, { version: 3, name: "later" }, caller)).ok).toBe(true);
      expect(await eraseConfirmedAuditImages(id, selection, caller)).toMatchObject({
        ok: false,
        error: { code: "AUDIT_SELECTION_CHANGED" },
      });
      await engine.store.transaction([{ sql: "DROP TRIGGER grids_context_schema" }]);
      expect(await reconcileAuditDestruction(id, selection.jobId, caller)).toMatchObject({
        ok: false,
        error: { code: "DESTRUCTION_UNRESOLVED" },
      });
      await engine.store.transaction([{ sql: schemaGuard("IF NOT EXISTS ") }]);
      const before = await engine.store.query("SELECT * FROM grids_audit");
      expect(await reconcileAuditDestruction(id, selection.jobId, caller)).toEqual(ok());
      expect(await engine.store.query("SELECT * FROM grids_audit")).toEqual(before);
      expect(
        await sql<
          { state: string; superseded_version: number }[]
        >`SELECT state,superseded_version FROM grids.content_destructions WHERE base_id=${id}::uuid`,
      ).toEqual([{ state: "superseded", superseded_version: 4 }]);
      expect(await beginAuditDestruction(id, selection.jobId, caller)).toMatchObject({ ok: false, error: { status: 409 } });
      expect(await eraseConfirmedAuditImages(id, selection, caller)).toMatchObject({
        ok: false,
        error: { code: "DESTRUCTION_INTENT_REQUIRED" },
      });
      expect(await restoreBackup(id, { version: 4, before: 3 }, caller)).toMatchObject({ ok: true, data: { schemaVersion: 5 } });
    },
  );

  retentionTest("audit-image erasure preserves history and pending event semantics independently of image contents", async () => {
    const id = await fixture();
    const opened = await openBase(id, caller, "admin");
    if (!opened.ok) throw new Error(opened.error.message);
    await applySchema(
      opened.data,
      { id: `account:${anna.id}` },
      {
        ...opened.data.schema,
        tables: opened.data.schema.tables.map((table) =>
          table.name === "entry"
            ? {
                ...table,
                fields: [...table.fields, { name: "number", type: "sequence" as const, prefix: "E-", width: 4 }],
                rules: { finalise: { sequenceField: "number", requires: ["body"] } },
              }
            : table,
        ),
      },
      { expectVersion: 2, backupName: "retention-event-metadata" },
    );
    const engine = await GridsBase.open(opened.data.store, frozenClock());
    const actor = { id: `account:${anna.id}` };
    const record = await engine.insert(actor, "entry", { body: "First retained value" });
    await engine.delete(actor, "entry", record);
    await engine.restore(actor, "entry", record, { expectRevision: 1 });
    await engine.update(actor, "entry", record, { body: "Second retained value" });
    await engine.update(actor, "entry", record, {}, { finalize: true });
    const beforeHistory = await recordHistory(id, "entry", String(record), {}, caller);
    if (!beforeHistory.ok) throw new Error(beforeHistory.error.message);
    const beforeSummary = await readChanges(engine, "entry", record, { limit: 100 });
    // Publication uses the database clock; compare the stable event identity and semantics across the two deliveries.
    const events = (tx: SQL) => tx`SELECT id,payload-'time' AS payload FROM events.outbox
      WHERE app_id='grids' AND kind='event' AND payload->'place'->>'id'=${id} ORDER BY seq`;
    const rollback = new Error("baseline only");
    let expected: Awaited<ReturnType<typeof events>> = [];
    try {
      setSystemTime(new Date("2026-12-10T12:00:00.000Z"));
      await expect(
        sql.begin(async (tx) => {
          await publishStoreChanges(tx, id, engine.store, 0);
          expected = await events(tx);
          throw rollback;
        }),
      ).rejects.toBe(rollback);
      const page = await auditImageInventory(engine.store);
      // This engine test's trusted authorizer selects all images, including the finalisation event.
      await eraseAuditImages(
        engine.store,
        {
          jobId: testUuid(),
          schemaVersion: engine.schema.version,
          throughAuditId: page.throughAuditId,
          binding: page.binding,
          items: page.entries.map((event) => ({
            auditId: event.auditId,
            tableId: event.tableId!,
            before: event.images.before,
            after: event.images.after,
          })),
        },
        { actor: actor.id, now: new Date().toISOString(), authorize: async () => {} },
      );
      const history = await recordHistory(id, "entry", String(record), {}, caller);
      if (!history.ok) throw new Error(history.error.message);
      expect(history.data.entries).toEqual(beforeHistory.data.entries.map((entry) => ({ ...entry, before: null, after: null })));
      expect(history.data.entries.map((entry) => entry.action)).toEqual([undefined, "trash", "restore", undefined, undefined]);
      expect(await readChanges(engine, "entry", record, { limit: 100 })).toEqual(beforeSummary);
      await sql.begin((tx) => publishStoreChanges(tx, id, engine.store, 0));
      expect(await events(sql)).toEqual(expected);
      expect(expected).toHaveLength(6);
      expect(JSON.stringify(await engine.store.query("SELECT value FROM grids_meta WHERE key GLOB 'audit_event:*'"))).not.toContain(
        "retained value",
      );
    } finally {
      setSystemTime();
    }
  });

  retentionTest("audit-image erasure checks the live policy, exact expiry and Holds under the base lock", async () => {
    const id = await fixture();
    const opened = await openBase(id, caller, "admin");
    if (!opened.ok) throw new Error(opened.error.message);
    const engine = new GridsBase(opened.data.store, opened.data.schema, frozenClock());
    const record = await engine.insert({ id: `account:${anna.id}` }, "entry", { body: "First retained body" });
    await engine.update({ id: `account:${anna.id}` }, "entry", record, { body: "Second retained body" });
    const page = await auditImageInventory(engine.store);
    const first = page.entries[0]!;
    const selection = {
      generation: 0,
      schemaVersion: engine.schema.version,
      jobId: testUuid(),
      throughAuditId: page.throughAuditId,
      binding: page.binding,
      items: [{ auditId: first.auditId, tableId: first.tableId!, before: false, after: true }],
    };
    const boundary = Date.parse(first.successor!.at) + 86_400_000;
    try {
      setSystemTime(new Date(boundary));
      expect(await prepareAuditDestruction(id, selection, caller)).toEqual(ok());
      expect(await beginAuditDestruction(id, selection.jobId, caller)).toMatchObject({
        ok: false,
        error: { code: "RETENTION_POLICY_REQUIRED" },
      });
      expect(await eraseConfirmedAuditImages(id, selection, caller)).toMatchObject({
        ok: false,
        error: { code: "DESTRUCTION_INTENT_REQUIRED" },
      });
      expect((await setPolicy(id, "entry", { revision: 0, minimumDays: 1 }, caller)).ok).toBe(true);
      setSystemTime(new Date(boundary - 1));
      expect(await beginAuditDestruction(id, selection.jobId, caller)).toMatchObject({ ok: false, error: { code: "RETENTION_PENDING" } });
      setSystemTime(new Date(boundary));
      expect(await beginAuditDestruction(id, selection.jobId, caller)).toMatchObject({ ok: true });
      setSystemTime(new Date(boundary - 1));
      expect(await eraseConfirmedAuditImages(id, selection, caller)).toMatchObject({ ok: false, error: { code: "RETENTION_PENDING" } });
      setSystemTime(new Date(boundary));
      for (const scope of [{ type: "base" as const }, { type: "table" as const, table: "entry", tableId: first.tableId! }]) {
        const hold = { ...holdInput(), scope };
        expect(await createHold(id, hold, caller)).toMatchObject({ ok: false, error: { code: "PURGE_IN_PROGRESS" } });
        // Simulate existing hold evidence independently of new-Hold admission to pin the erasure's live recheck.
        await sql`INSERT INTO grids.preservation_holds(id,base_id,table_id,table_name,reason,created_by)
          VALUES(${hold.id}::uuid,${id}::uuid,${scope.type === "table" ? scope.tableId : null}::uuid,
            ${scope.type === "table" ? scope.table : null},${hold.reason},${`account:${anna.id}`})`;
        expect(await eraseConfirmedAuditImages(id, selection, caller)).toMatchObject({ ok: false, error: { code: "PURGE_HELD" } });
        expect((await releaseHold(id, hold.id, { reason: "Review finished" }, caller)).ok).toBe(true);
      }
      expect((await engine.audit("entry", record))[0]!.after).not.toBeNull();
      expect(await eraseConfirmedAuditImages(id, selection, callerOf(outsider))).toMatchObject({ ok: false, error: { status: 404 } });
      expect(await eraseConfirmedAuditImages(id, { ...selection, generation: 1 }, caller)).toMatchObject({
        ok: false,
        error: { status: 409 },
      });
      for (const changed of [
        { ...selection, binding: "stale review" },
        { ...selection, schemaVersion: 999 },
        { ...selection, items: [{ ...selection.items[0]!, tableId: testUuid() }] },
        { ...selection, items: [{ ...selection.items[0]!, before: true, after: false }] },
      ])
        expect(await eraseConfirmedAuditImages(id, changed, caller)).toMatchObject({
          ok: false,
          error: { code: "DESTRUCTION_INTENT_REQUIRED", status: 409 },
        });
      expect(await eraseConfirmedAuditImages(id, selection, caller)).toEqual(ok());
      expect(await eraseConfirmedAuditImages(id, { ...selection, jobId: testUuid() }, caller)).toMatchObject({
        ok: false,
        error: { code: "DESTRUCTION_INTENT_REQUIRED", status: 409 },
      });
      expect((await engine.audit("entry", record))[0]!.after).toBeNull();
      expect((await engine.audit("entry", record))[1]!.before).not.toBeNull();
      const trace = await engine.store.query("SELECT * FROM grids_audit_erasures");
      expect(trace).toHaveLength(1);
      expect(JSON.stringify(trace)).not.toContain("retained body");
      expect((await setPolicy(id, "entry", { revision: 1, minimumDays: 30 }, caller)).ok).toBe(true);
      expect(await eraseConfirmedAuditImages(id, selection, caller)).toMatchObject({ ok: false, error: { code: "RETENTION_PENDING" } });
      expect(await engine.store.query("SELECT * FROM grids_audit_erasures")).toEqual(trace);
    } finally {
      setSystemTime();
    }
  });

  retentionTest("audit-image erasure refuses terminal images and pins its policy lookup independently of target count", async () => {
    const id = await fixture();
    const opened = await openBase(id, caller, "admin");
    if (!opened.ok) throw new Error(opened.error.message);
    const engine = new GridsBase(opened.data.store, opened.data.schema, frozenClock());
    const record = await engine.insert({ id: `account:${anna.id}` }, "entry", { body: "First retained body" });
    await engine.update({ id: `account:${anna.id}` }, "entry", record, { body: "Second retained body" });
    const page = await auditImageInventory(engine.store);
    expect((await setPolicy(id, "entry", { revision: 0, minimumDays: 1 }, caller)).ok).toBe(true);
    const selection = {
      generation: 0,
      schemaVersion: engine.schema.version,
      jobId: testUuid(),
      throughAuditId: page.throughAuditId,
      binding: page.binding,
      items: [{ auditId: page.entries[1]!.auditId, tableId: page.entries[1]!.tableId!, before: false, after: true }],
    };
    try {
      setSystemTime(new Date("2026-12-09T12:00:00Z"));
      expect(await prepareAuditDestruction(id, selection, caller)).toEqual(ok());
      expect(await beginAuditDestruction(id, selection.jobId, caller)).toMatchObject({
        ok: false,
        error: { code: "RETENTION_UNRESOLVED" },
      });
      expect(await eraseConfirmedAuditImages(id, selection, caller)).toMatchObject({
        ok: false,
        error: { code: "DESTRUCTION_INTENT_REQUIRED" },
      });
      expect(await cancelPendingAuditDestruction(id, selection.jobId, caller)).toEqual(ok());
      const meter = await meterSql();
      try {
        for (const count of [1, 2]) {
          const record = await engine.insert({ id: `account:${anna.id}` }, "entry", { body: "Another first body" });
          await engine.update({ id: `account:${anna.id}` }, "entry", record, { body: "Another second body" });
          const page = await auditImageInventory(engine.store);
          const first = page.entries.at(-2)!;
          const last = page.entries.at(-1)!;
          const confirmed = {
            ...selection,
            jobId: testUuid(),
            throughAuditId: page.throughAuditId,
            items: [
              { auditId: first.auditId, tableId: first.tableId!, before: false, after: true },
              ...(count === 2 ? [{ auditId: last.auditId, tableId: last.tableId!, before: true, after: false }] : []),
            ],
          };
          expect(await prepareAuditDestruction(id, confirmed, caller)).toEqual(ok());
          const starting = await meter.during(async () => {
            expect(await beginAuditDestruction(id, confirmed.jobId, caller)).toMatchObject({ ok: true });
          });
          expect(starting.filter((statement) => statement.startsWith("SELECT state,selection"))).toHaveLength(1);
          expect(starting.filter((statement) => statement.startsWith("SELECT selected.table_id,p.minimum_days"))).toHaveLength(1);
          expect(starting.filter((statement) => statement.startsWith("UPDATE grids.content_destructions"))).toHaveLength(1);
          const statements = await meter.during(async () => {
            expect(await eraseConfirmedAuditImages(id, confirmed, caller)).toEqual(ok());
          });
          const policyReads = statements.filter((statement) => statement.startsWith("SELECT selected.table_id,p.minimum_days"));
          expect(policyReads).toHaveLength(1);
          expect(statements.filter((statement) => statement.startsWith("SELECT state FROM grids.content_destructions"))).toHaveLength(1);
          expect(
            statements.filter((statement) => statement.startsWith("UPDATE grids.content_destructions SET state='destroyed'")),
          ).toHaveLength(1);
        }
      } finally {
        await meter.close();
      }
    } finally {
      setSystemTime();
    }
  });

  retentionTest(
    "the settings' summary groups periods, counts tables without one and names who set each hold, in four statements",
    async () => {
      const id = await fixture();
      expect((await setPolicy(id, "other", { revision: 0, minimumDays: 3650 }, caller)).ok).toBe(true);
      expect((await setPolicy(id, "entry", { revision: 0, minimumDays: 3650 }, caller)).ok).toBe(true);
      // a period taken back leaves its table without one
      expect((await setPolicy(id, "third", { revision: 0, minimumDays: 30 }, caller)).ok).toBe(true);
      expect((await setPolicy(id, "third", { revision: 1, minimumDays: null }, caller)).ok).toBe(true);
      const onBase = { ...holdInput(), reason: "Audit 2026" };
      const onTable = { ...holdInput(), scope: { type: "table" as const, table: "entry", tableId: identity(id, "entry") } };
      expect((await createHold(id, onBase, caller)).ok).toBe(true);
      expect((await createHold(id, onTable, caller)).ok).toBe(true);
      const base = await getBase(id, caller);
      if (!base.ok) throw new Error(base.error.message);
      const read: { summary?: Awaited<ReturnType<typeof retentionSummary>> } = {};
      const meter = await meterSql();
      try {
        expect(
          await meter.during(async () => {
            read.summary = await retentionSummary(base.data, testCaller(caller));
          }),
        ).toHaveLength(4);
      } finally {
        await meter.close();
      }
      expect(read.summary).toEqual({
        periods: [{ days: 3650, tables: ["entry", "other"] }],
        without: 1,
        holds: [
          { id: onBase.id, reason: "Audit 2026", since: expect.any(String), by: anna.displayName },
          { id: onTable.id, reason: "Preserve the case", table: "entry", since: expect.any(String), by: anna.displayName },
        ],
        more: false,
      });
      expect(await retentionSummary(base.data, callerOf(outsider))).toBeNull();
    },
  );

  retentionTest(
    "the summary keeps a period with its table, not its name: a table made again has none until a restore brings the old one back",
    async () => {
      const id = await fixture();
      expect((await setPolicy(id, "other", { revision: 0, minimumDays: 30 }, caller)).ok).toBe(true);
      const summary = async () => {
        const base = await getBase(id, caller);
        if (!base.ok) throw new Error(base.error.message);
        return retentionSummary(base.data, caller);
      };
      expect(await summary()).toMatchObject({ periods: [{ days: 30, tables: ["other"] }], without: 2 });
      // the table goes and comes again under its name: the new one has no period, and the old one fills no page
      expect((await removeTable(id, "other", { version: 2 }, caller)).ok).toBe(true);
      expect((await addTable(id, { version: 3, name: "other" }, caller)).ok).toBe(true);
      // with a hold, so its setter's name is read too: the pinned four statements
      const held = { ...holdInput(), reason: "Audit 2026" };
      expect((await createHold(id, held, caller)).ok).toBe(true);
      const meter = await meterSql();
      try {
        const read: { summary?: Awaited<ReturnType<typeof retentionSummary>> } = {};
        const base = await getBase(id, caller);
        if (!base.ok) throw new Error(base.error.message);
        expect(
          await meter.during(async () => {
            read.summary = await retentionSummary(base.data, testCaller(caller));
          }),
        ).toHaveLength(4);
        expect(read.summary).toMatchObject({ periods: [], without: 3 });
      } finally {
        await meter.close();
      }
      // a restore from before the removal brings the old table back, and its period with it
      expect((await releaseHold(id, held.id, { reason: "Audit closed" }, caller)).ok).toBe(true);
      expect(await restoreBackup(id, { version: 4, before: 3 }, caller)).toMatchObject({ ok: true });
      expect(await summary()).toMatchObject({ periods: [{ days: 30, tables: ["other"] }], without: 2 });
    },
  );

  retentionTest("a summary whose read fails says it cannot be read; a programming error still throws", async () => {
    const id = await fixture();
    expect((await createHold(id, { ...holdInput(), reason: "Audit 2026" }, caller)).ok).toBe(true);
    const base = await getBase(id, caller);
    if (!base.ok) throw new Error(base.error.message);
    const warning = spyOn(console, "warn").mockImplementation(() => {});
    // the names of who set the holds come from Postgres too: a lost connection there is the unavailable state
    const lost = spyOn(peopleModule, "people").mockRejectedValueOnce(
      new SQL.PostgresError("Connection closed", { code: "ERR_POSTGRES_CONNECTION_CLOSED" }),
    );
    try {
      expect(await retentionSummary(base.data, caller)).toBeNull();
      lost.mockRejectedValueOnce(new TypeError("names is not iterable"));
      await expect(retentionSummary(base.data, caller)).rejects.toThrow(TypeError);
    } finally {
      lost.mockRestore();
      warning.mockRestore();
    }
  });

  retentionTest("backup operations fail closed without their production guard", async () => {
    const id = await fixture();
    expect((await removeTable(id, "third", { version: 2 }, caller)).ok).toBe(true);
    const opened = await openBase(id, caller, "admin");
    if (!opened.ok) throw new Error(opened.error.message);
    await opened.data.store.duplicate("unbound-cleanup");
    const host = new PlatformHost(async () => 64 * 1024 * 1024);
    const copies = await host.copies(id);
    installPurgeGuard();
    expect(await restoreBackup(id, { version: 3, before: 3 }, caller)).toMatchObject({
      ok: false,
      error: { code: "PURGE_GUARD_UNAVAILABLE", status: 503 },
    });
    const warning = spyOn(console, "warn").mockImplementation(() => {});
    try {
      await cleanBaseBackups(id);
      expect(warning.mock.calls).toEqual([
        [
          "[grids:v2-backup-cleanup]",
          "Backup cleanup deferred",
          {
            baseId: id,
            code: "PURGE_GUARD_UNAVAILABLE",
            backupCopies: copies.length,
            backupCopiesComplete: true,
          },
        ],
      ]);
      warning.mockClear();
      installPurgeGuard(retentionBackupHoldGuard);
      const clean = spyOn(PlatformHost.prototype, "unpublishedCopies").mockRejectedValueOnce(
        new GridsDbError("private record data", "unavailable"),
      );
      try {
        await cleanBaseBackups(id);
        expect(warning.mock.calls).toEqual([["[grids:v2-backup-cleanup]", "Backup cleanup deferred", { baseId: id, code: "unavailable" }]]);
      } finally {
        clean.mockRestore();
      }
    } finally {
      warning.mockRestore();
    }
    expect(await host.copies(id)).toEqual(copies);
  });

  retentionTest(
    "base and table Holds cover restore and cleanup; releasing them permits restore but retains copies for confirmation",
    async () => {
      for (const scope of [{ type: "base" as const }, { type: "table" as const, table: "entry" }]) {
        const id = await fixture();
        expect((await removeTable(id, "third", { version: 2 }, caller)).ok).toBe(true);
        expect(
          (
            await changeFields(
              id,
              "entry",
              {
                version: 3,
                fields: [
                  { id: "body", name: "Body", type: "text" },
                  { id: "note", name: "Note", type: "text" },
                ],
              },
              caller,
            )
          ).ok,
        ).toBe(true);
        const opened = await openBase(id, caller, "admin");
        if (!opened.ok) throw new Error(opened.error.message);
        await opened.data.insert({ id: `account:${anna.id}` }, "entry", {
          body: "Preserved after the backup",
          note: "This field is absent from the backup",
        });
        const extra = await opened.data.store.duplicate("held-cleanup");
        const host = new PlatformHost(async () => 64 * 1024 * 1024);
        const copies = await host.copies(id);
        const [directory] = await sql`SELECT generation, object FROM grids.bases WHERE id=${id}::uuid`;
        const held = { ...holdInput(), scope: scope.type === "base" ? scope : { ...scope, tableId: identity(id, "entry") } };
        expect((await createHold(id, held, caller)).ok).toBe(true);
        expect(await restoreBackup(id, { version: 4, before: 3 }, caller)).toMatchObject({
          ok: false,
          error: { code: "PURGE_HELD", status: 409 },
        });
        // Background cleanup has no request caller, and still checks Holds.
        await cleanBaseBackups(id);
        expect(await host.copies(id)).toEqual(copies);
        expect((await sql`SELECT generation, object FROM grids.bases WHERE id=${id}::uuid`)[0]).toEqual(directory);
        expect(await extra.query("SELECT body, note FROM entry")).toEqual([
          { body: "Preserved after the backup", note: "This field is absent from the backup" },
        ]);
        expect((await releaseHold(id, held.id, { reason: "Preservation completed" }, caller)).ok).toBe(true);
        await cleanBaseBackups(id);
        const keep = await currentBackup(opened.data.store);
        if (!keep) throw new Error("Missing fixture backup");
        expect(await host.copies(id)).toEqual(copies);
        expect(await restoreBackup(id, { version: 4, before: 3 }, caller)).toMatchObject({ ok: true, data: { schemaVersion: 5 } });
      }
    },
  );

  retentionTest("cleanup checks candidate incarnations, including removed tables, and refuses partial attribution", async () => {
    const id = await fixture();
    const opened = await openBase(id, caller, "admin");
    if (!opened.ok) throw new Error(opened.error.message);
    // A copy without this incarnation is unrelated to the table Hold.
    const host = new PlatformHost(async () => 64 * 1024 * 1024);
    const unrelated = await GridsBase.create(host, `${id}:backup:unrelated`, { version: 1, tables: [] }, frozenClock());
    const held = { ...holdInput(), scope: { type: "table" as const, table: "entry", tableId: identity(id, "entry") } };
    expect((await createHold(id, held, caller)).ok).toBe(true);
    await cleanBaseBackups(id);
    expect(await host.copies(id)).toContain(unrelated.store.name);
    // Even after removal, the historical incarnation still belongs to this copy.
    const historical = await opened.data.store.duplicate("historical");
    const base = await GridsBase.open(historical, frozenClock());
    await applySchema(
      base,
      { id: `account:${anna.id}` },
      { ...base.schema, tables: base.schema.tables.filter((table) => table.name !== "entry") },
      { expectVersion: 2, backupName: "before-removal" },
    );
    const mixed = await GridsBase.create(host, `${id}:backup:mixed-unrelated`, { version: 1, tables: [] }, frozenClock());
    await cleanBaseBackups(id);
    expect(await host.copies(id)).toContain(historical.name);
    expect(await host.copies(id)).toContain(mixed.store.name);
    expect((await releaseHold(id, held.id, { reason: "Check the next attribution case" }, caller)).ok).toBe(true);
    await cleanBaseBackups(id);
    expect(await host.copies(id)).toContain(historical.name);
    // Unknown catalog attribution cannot authorize cleanup while a table Hold exists.
    const partial = await opened.data.store.duplicate("partial");
    await partial.transaction([{ sql: "UPDATE grids_meta SET value='0' WHERE key='table_lifetimes'" }]);
    expect((await createHold(id, { ...held, id: testUuid() }, caller)).ok).toBe(true);
    await cleanBaseBackups(id);
    expect(await host.copies(id)).toContain(partial.name);
  });

  retentionTest("normal field removal succeeds after several destructive changes while published history stays retained", async () => {
    const id = await fixture();
    const fields = ["body", "one", "two", "three", "four"].map((name) => ({ id: name, name, type: "text" as const }));
    expect(await changeFields(id, "entry", { version: 2, fields }, caller)).toMatchObject({ ok: true });
    for (let index = 0; index < 4; index++) {
      expect(await changeFields(id, "entry", { version: 3 + index, fields: fields.slice(0, 4 - index) }, caller)).toMatchObject({
        ok: true,
      });
    }
    expect(await new PlatformHost(async () => 64 * 1024 * 1024).copies(id)).toHaveLength(4);
    const base = await openBase(id, caller, "admin");
    if (!base.ok) throw new Error(base.error.message);
    expect(base.data.schema.tables.find((t) => t.name === "entry")!.fields.map((f) => f.name)).toEqual(["body"]);
  });

  retentionTest("storage quota refusal keeps schema intact and tells the caller how to retry", async () => {
    const id = await fixture();
    const client = connectRsql(GRIDS_RSQL_BUDGETS),
      original = client.database.bind(client);
    const traps: { mockRestore(): void }[] = [];
    const intercepted = spyOn(client, "database").mockImplementation(async (...args) => {
      const db = await original(...args);
      traps.push(
        spyOn(db.query, "transaction").mockResolvedValue({
          ok: false,
          status: 507,
          headers: new Headers(),
          error: { error: "quota_exceeded", message: "Namespace quota exceeded" },
        }),
      );
      return db;
    });
    try {
      expect(
        await changeFields(id, "entry", { version: 2, fields: [{ id: "body", name: "body", type: "text", maxLength: 100 }] }, caller),
      ).toMatchObject({
        ok: false,
        error: {
          code: "BASE_STORAGE_QUOTA",
          status: 409,
          message: "The storage quota is full. Ask a Cloud administrator to increase storage, then retry the change.",
        },
      });
    } finally {
      intercepted.mockRestore();
      for (const trap of traps) trap.mockRestore();
    }
    const opened = await openBase(id, caller, "admin");
    if (!opened.ok) throw new Error(opened.error.message);
    expect(opened.data.schema.version).toBe(2);
  });

  retentionTest("retained copies exhaust a combined byte quota, and increasing it allows the exact schema change", async () => {
    const id = await fixture();
    const previous = await app.settings.get("grids.retained_bytes");
    const host = new PlatformHost(async () => 64 * 1024 * 1024);
    const opened = await openBase(id, caller, "admin");
    if (!opened.ok) throw new Error(opened.error.message);
    await opened.data.insert({ id: `account:${anna.id}` }, "entry", { body: "Fictional content ".repeat(9000) });
    const fields = [
      { id: "body", name: "Body", type: "text" as const },
      { id: "note", name: "Note", type: "text" as const },
    ];
    let version = 2,
      completed = 0;
    try {
      await writeKey("grids.retained_bytes", 1_048_576);
      await invalidateSettingsCache(["grids.retained_bytes"]);
      for (let attempt = 0; attempt < 12; attempt++) {
        const added = await changeFields(id, "entry", { version, fields }, caller);
        if (!added.ok) throw new Error(added.error.message);
        version++;
        const removed = await changeFields(id, "entry", { version, fields: fields.slice(0, 1) }, caller);
        if (!removed.ok) {
          expect(removed.error).toMatchObject({ code: "BASE_STORAGE_QUOTA", status: 409 });
          break;
        }
        completed++;
        version++;
      }
      expect(completed).toBeGreaterThan(0);
      expect(completed).toBeLessThan(12);
      const current = await openBase(id, caller, "admin");
      if (!current.ok) throw new Error(current.error.message);
      expect(current.data.schema.version).toBe(version);
      expect(current.data.schema.tables.find((table) => table.name === "entry")!.fields).toHaveLength(2);
      const usage = await host.backupUsage(id, id, AbortSignal.timeout(5000));
      expect(usage.backupBytesComplete).toBe(true);
      expect(usage.backupBytes).toBeLessThanOrEqual(1_048_576);
      const meter = await meterSql();
      try {
        const statements = await meter.during(() =>
          new PlatformHost(
            async () => 1_048_576,
            undefined,
            async () => 1_048_576,
          ).checkCopyQuota(id, id),
        );
        expect(statements).toHaveLength(1);
      } finally {
        await meter.close();
      }
      expect(await restoreBackup(id, { version, before: version - 1 }, caller)).toMatchObject({
        ok: false,
        error: { code: "BASE_STORAGE_QUOTA", status: 409 },
      });
      await writeKey("grids.retained_bytes", 2_097_152);
      await invalidateSettingsCache(["grids.retained_bytes"]);
      expect(await changeFields(id, "entry", { version, fields: fields.slice(0, 1) }, caller)).toMatchObject({ ok: true });
    } finally {
      await writeKey("grids.retained_bytes", previous);
      await invalidateSettingsCache(["grids.retained_bytes"]);
    }
  });

  retentionTest("table Holds expose retained bytes while published history does not consume working-copy admission", async () => {
    setSystemTime(new Date("2026-12-05T12:00:00Z"));
    const id = await fixture();
    const host = new PlatformHost(async () => 64 * 1024 * 1024);
    const held = await createHold(
      id,
      {
        ...holdInput(),
        scope: { type: "table", table: "entry", tableId: identity(id, "entry") },
      },
      caller,
    );
    if (!held.ok) throw new Error(held.error.message);
    const originalUsage = host.backupUsage.bind(host);
    const usage = spyOn(PlatformHost.prototype, "backupUsage");
    const counts = spyOn(PlatformHost.prototype, "backupCounts");
    try {
      expect((await removeTable(id, "third", { version: 2 }, caller)).ok).toBe(true);
      expect((await removeTable(id, "other", { version: 3 }, caller)).ok).toBe(true);
      expect(usage).not.toHaveBeenCalled();
      expect(counts).toHaveBeenCalledTimes(2);
      const opened = await openBase(id, caller, "admin");
      if (!opened.ok) throw new Error(opened.error.message);
      const copies = await host.copies(id);
      expect(copies).toHaveLength(BASE_OBJECTS_MAX - 1);
      const measured = await host.backupUsage(id, opened.data.store.name, AbortSignal.timeout(5000));
      expect(measured).toMatchObject({ backupCopies: 2, backupCopiesComplete: true, backupBytesComplete: true });
      expect(measured.backupBytes).toBeGreaterThan(0);
      expect(await getBaseBackupUsage(id, caller)).toMatchObject({ ok: false, error: { status: 403 } });
      const operator = callerOf({ ...anna, roles: ["admin"] });
      expect(await getBaseBackupUsage(id, operator)).toMatchObject({
        ok: true,
        data: { ...measured, activeHolds: 1, maxObjects: BASE_OBJECTS_MAX },
      });
      expect(await getBaseBackupUsage(testUuid(), operator)).toMatchObject({ ok: false, error: { status: 404 } });
      const inspecting = Promise.withResolvers<void>();
      const finishInspection = Promise.withResolvers<void>();
      usage.mockImplementationOnce(async (...args) => {
        inspecting.resolve();
        await finishInspection.promise;
        return originalUsage(...args);
      });
      const inspection = getBaseBackupUsage(id, operator);
      try {
        await inspecting.promise;
        await sql.begin(async (tx) => {
          expect(await tx`SELECT id FROM grids.bases WHERE id=${id}::uuid FOR UPDATE NOWAIT`).toHaveLength(1);
        });
      } finally {
        finishInspection.resolve();
        await inspection;
      }
      const reportApi = createV2AdminApi({
        requireAdmin: async (c, next) => {
          c.set("actor", operator.actor);
          c.set("accessSubject", operator.accessSubject);
          c.set("credentialKind", operator.actor.kind === "user" ? "session" : "api_key");
          c.set("credentialScopes", operator.actor.kind === "service_account" ? operator.actor.scopes : []);
          await next();
        },
      });
      const report = await reportApi.request(`/bases/${id}/backup-usage`);
      expect(report.status).toBe(200);
      expect(await report.json()).toMatchObject({ ...measured, activeHolds: 1, maxObjects: BASE_OBJECTS_MAX });
      const offline = spyOn(connectRsql(GRIDS_RSQL_BUDGETS), "database").mockRejectedValueOnce(new RsqlTransportError("rsql_unavailable"));
      try {
        expect(await host.backupUsage(id, opened.data.store.name, AbortSignal.timeout(5000))).toEqual({
          backupCopies: 2,
          backupCopiesComplete: true,
          backupBytes: 0,
          backupBytesComplete: false,
        });
      } finally {
        offline.mockRestore();
      }
      const badReport = await reportApi.request("/bases/not-an-id/backup-usage");
      expect(badReport.status).toBe(400);
      // Published history does not exhaust the three working-copy slots.
      expect((await addTable(id, { version: 4, name: "more" }, caller)).ok).toBe(true);
      expect((await removeTable(id, "more", { version: 5 }, caller)).ok).toBe(true);
      expect(await host.copies(id)).toHaveLength(3);
      expect((await addTable(id, { version: 6, name: "fourth" }, caller)).ok).toBe(true);
      expect((await removeTable(id, "fourth", { version: 7 }, caller)).ok).toBe(true);
      expect(await host.copies(id)).toHaveLength(4);
      const active = await openBase(id, caller, "admin");
      if (!active.ok) throw new Error(active.error.message);
      expect(await host.hasBackupCapacity(id, active.data.store.name, "v9")).toBe(true);
      await expect(host.hasBackupCapacity(id, active.data.store.name, "v9", AbortSignal.abort())).rejects.toThrow();
      expect((await releaseHold(id, held.data.id, { reason: "Preservation completed" }, caller)).ok).toBe(true);
      await cleanBaseBackups(id);
      expect(await host.copies(id)).toHaveLength(4);
    } finally {
      usage.mockRestore();
      counts.mockRestore();
      setSystemTime();
    }
  });

  retentionTest("a Hold on a recreated table does not hold a copy of only its old incarnation", async () => {
    const id = await fixture();
    const opened = await openBase(id, caller, "admin");
    if (!opened.ok) throw new Error(opened.error.message);
    const old = await opened.data.store.duplicate("old-incarnation");
    const oldId = identity(id, "entry");
    // Keep this historical fixture through the schema services' automatic cleanup.
    installPurgeGuard();
    expect((await removeTable(id, "entry", { version: 2 }, caller)).ok).toBe(true);
    expect((await addTable(id, { version: 3, name: "entry" }, caller)).ok).toBe(true);
    installPurgeGuard(retentionBackupHoldGuard);
    const host = new PlatformHost(async () => 64 * 1024 * 1024);
    expect(await host.copies(id)).toContain(old.name);
    const current = await openBase(id, caller, "admin");
    if (!current.ok) throw new Error(current.error.message);
    const newId = await activeTableIdentity(current.data.store, "entry");
    expect(newId).not.toBe(oldId);
    expect((await createHold(id, { ...holdInput(), scope: { type: "table", table: "entry", tableId: newId } }, caller)).ok).toBe(true);
    await cleanBaseBackups(id);
    expect(await host.copies(id)).toContain(old.name);
  });

  retentionTest("cleanup retains unconfirmed copies before and after a later Hold", async () => {
    const id = await fixture();
    const opened = await openBase(id, caller, "admin");
    if (!opened.ok) throw new Error(opened.error.message);
    const extra = await opened.data.store.duplicate("before-hold");
    const host = new PlatformHost(async () => 64 * 1024 * 1024);
    await cleanBaseBackups(id);
    expect(await host.copies(id)).toContain(extra.name);
    expect((await createHold(id, holdInput(), caller)).ok).toBe(true);
    await cleanBaseBackups(id);
    expect(await host.copies(id)).toContain(extra.name);
  });

  retentionTest("a Hold writer waits for the restore guard transaction and preserves every earlier copy", async () => {
    const id = await fixture();
    expect((await createRecord(id, "entry", { body: "Before the backup" }, caller)).ok).toBe(true);
    expect((await removeTable(id, "third", { version: 2 }, caller)).ok).toBe(true);
    const later = await createRecord(id, "entry", { body: "After the backup" }, caller);
    if (!later.ok) throw new Error(later.error.message);
    const opened = await openBase(id, caller, "admin");
    if (!opened.ok) throw new Error(opened.error.message);
    const host = new PlatformHost(async () => 64 * 1024 * 1024);
    const copies = await host.copies(id);
    const [before] = await sql<{ generation: number; object: string | null }[]>`
      SELECT generation, object FROM grids.bases WHERE id=${id}::uuid`;
    if (!before) throw new Error("Missing fixture base");
    const checked: { pid: number; locked: boolean }[] = [];
    installPurgeGuard(async (target, context) => {
      if (target.kind === "base" && target.baseId === id && target.operation === "backup_restore") {
        // A waiter alone would still pass if the guard moved before FOR UPDATE or used another connection.
        // Pin the guard's own transaction, then identify the Hold writer blocked by that same backend below.
        const [lock] = await context.tx<{ pid: number; locked: boolean }[]>`SELECT pg_backend_pid() AS pid, EXISTS (
          SELECT 1 FROM pg_locks WHERE pid=pg_backend_pid() AND relation='grids.bases'::regclass
            AND mode='RowShareLock' AND granted
        ) AS locked`;
        if (lock) checked.push(lock);
      }
      return retentionBackupHoldGuard(target, context);
    });
    const paused = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const restoring = restoreBackup(id, { version: 3, before: 3 }, caller, {
      started: async () => {
        paused.resolve();
        await resume.promise;
      },
    });
    const hold = holdInput();
    let holding: ReturnType<typeof createHold> | undefined;
    try {
      await Promise.race([
        paused.promise,
        restoring.then(() => {
          throw new Error("Restore finished without reaching its started probe");
        }),
      ]);
      expect(checked).toHaveLength(1);
      expect(checked[0]!.locked).toBe(true);
      let completed = false;
      holding = createHold(id, hold, caller).finally(() => {
        completed = true;
      });
      const end = AbortSignal.timeout(GRIDS_RSQL_BUDGETS.statementMs);
      let waiting = false;
      while (!completed && !waiting) {
        end.throwIfAborted();
        const [state] = await sql<{ waiting: boolean }[]>`SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock'
            AND ${checked[0]!.pid}=ANY(pg_blocking_pids(pid)) AND query LIKE '%grids.bases%FOR UPDATE%'
        ) AS waiting`;
        waiting = state?.waiting === true;
        if (!waiting) await Bun.sleep(20);
      }
      expect(waiting).toBe(true);
      expect(completed).toBe(false);
    } finally {
      resume.resolve();
      await Promise.allSettled([restoring, ...(holding ? [holding] : [])]);
    }
    expect(await restoring).toMatchObject({ ok: true, data: { schemaVersion: 4 } });
    expect(await holding).toMatchObject({ ok: true, data: { id: hold.id, releasedAt: null } });
    expect(await listHolds(id, { status: "active" }, caller)).toMatchObject({ ok: true, data: { entries: [{ id: hold.id }] } });
    const restored = await openBase(id, caller, "admin");
    if (!restored.ok) throw new Error(restored.error.message);
    expect(await restored.data.get("entry", Number(later.data.record.id))).toBeNull();
    // The already-authorized restore finishes before the Hold takes effect; every earlier copy stays readable.
    expect(await opened.data.get("entry", Number(later.data.record.id))).toMatchObject({ body: "After the backup" });
    const restoredCopies = await host.copies(id);
    expect(restoredCopies).toEqual(expect.arrayContaining(copies));
    await cleanBaseBackups(id);
    expect(await host.copies(id)).toEqual(restoredCopies);
    const [after] = await sql`SELECT generation, object FROM grids.bases WHERE id=${id}::uuid`;
    expect(after?.generation).toBe(before.generation + 1);
    expect(after?.object).not.toBe(before.object ?? id);
    expect(await restoreBackup(id, { version: 4, before: 4 }, caller)).toMatchObject({
      ok: false,
      error: { code: "PURGE_HELD", status: 409 },
    });
    expect((await sql`SELECT generation, object FROM grids.bases WHERE id=${id}::uuid`)[0]).toEqual(after);
    expect(await host.copies(id)).toEqual(restoredCopies);
  });

  /** Trash the base and give the purge input with the deletion time Postgres stamped. */
  const trashBase = async (id: string) => {
    expect((await deleteBase(id, caller)).ok).toBe(true);
    const trashed = await getTrashedBase(id, caller);
    if (!trashed.ok) throw new Error(trashed.error.message);
    return { input: { deletionId: trashed.data.deletion.deletionId }, deletedAt: Date.parse(trashed.data.deletion.deletedAt) };
  };
  const unbind = () => {
    installSchemaHoldGuard();
    installPurgeGuard();
    installRecordPurgeGuard();
  };

  retentionTest(
    "the production binding deletes a trashed base for good once no hold and no period keeps it, and keeps record retention",
    async () => {
      installRetentionGuards();
      try {
        const id = await fixture();
        const record = await deletedDraft(id);
        expect(await purgeRecord(id, "entry", record, { revision: 1 }, caller)).toMatchObject({
          ok: false,
          error: { code: "RETENTION_POLICY_REQUIRED", status: 409 },
        });
        expect((await setPolicy(id, "entry", { revision: 0, minimumDays: 30 }, caller)).ok).toBe(true);
        // a hold on one table keeps the whole base, since its deletion removes every table
        const hold = { ...holdInput(), scope: { type: "table" as const, table: "other", tableId: identity(id, "other") } };
        expect((await createHold(id, hold, caller)).ok).toBe(true);
        const held = await trashBase(id);
        expect(await purgeBase(id, held.input, caller)).toMatchObject({ ok: false, error: { code: "PURGE_HELD", status: 409 } });
        expect((await restoreTrashedBase(id, held.input, caller)).ok).toBe(true);
        expect((await releaseHold(id, hold.id, { reason: "Case closed" }, caller)).ok).toBe(true);
        // the period runs from the base's deletion, to the millisecond
        const { input, deletedAt } = await trashBase(id);
        setSystemTime(new Date(deletedAt + 30 * 86_400_000 - 1));
        expect(await purgeBase(id, input, caller)).toMatchObject({ ok: false, error: { code: "RETENTION_PENDING", status: 409 } });
        setSystemTime(new Date(deletedAt + 30 * 86_400_000));
        expect((await purgeBase(id, input, caller)).ok).toBe(true);
        expect(await getTrashedBase(id, caller)).toMatchObject({ ok: false, error: { status: 404 } });
      } finally {
        unbind();
        setSystemTime();
      }
    },
  );

  /**
   * A base whose "loans" table only a kept backup still holds: the table came after the newest backup, and a restore of
   * that backup made it the active base, while the generation with "loans" became the kept backup.
   */
  const loansOnlyInBackup = async (minimumDays: number | null) => {
    const id = await fixture();
    expect((await removeTable(id, "third", { version: 2 }, caller)).ok).toBe(true);
    expect((await addTable(id, { version: 3, name: "loans" }, caller)).ok).toBe(true);
    const opened = await openBase(id, caller, "admin");
    if (!opened.ok) throw new Error(opened.error.message);
    const loans = await activeTableIdentity(opened.data.store, "loans");
    expect((await setRetentionPolicy(id, "loans", { tableId: loans, revision: 0, minimumDays: 30 }, caller)).ok).toBe(true);
    if (minimumDays !== 30)
      expect((await setRetentionPolicy(id, "loans", { tableId: loans, revision: 1, minimumDays }, caller)).ok).toBe(true);
    expect(await restoreBackup(id, { version: 4, before: 3 }, caller)).toMatchObject({ ok: true });
    const restored = await openBase(id, caller, "admin");
    if (!restored.ok) throw new Error(restored.error.message);
    // the active base's own catalog, with its removed tables too, no longer knows the incarnation
    expect((await tableLifetimes(restored.data.store)).entries.map((table) => table.id)).not.toContain(loans);
    return id;
  };

  retentionTest("a period of a table that only a kept backup holds keeps the base until it has run", async () => {
    installRetentionGuards();
    try {
      const id = await loansOnlyInBackup(30);
      const { input, deletedAt } = await trashBase(id);
      setSystemTime(new Date(deletedAt + 30 * 86_400_000 - 1));
      expect(await purgeBase(id, input, caller)).toMatchObject({ ok: false, error: { code: "RETENTION_PENDING", status: 409 } });
      setSystemTime(new Date(deletedAt + 30 * 86_400_000));
      expect((await purgeBase(id, input, caller)).ok).toBe(true);
      expect(await getTrashedBase(id, caller)).toMatchObject({ ok: false, error: { status: 404 } });
    } finally {
      unbind();
      setSystemTime();
    }
  });

  retentionTest("a disabled period of a table that only a kept backup holds keeps the base for good", async () => {
    installRetentionGuards();
    try {
      const id = await loansOnlyInBackup(null);
      const { input } = await trashBase(id);
      expect(await purgeBase(id, input, caller)).toMatchObject({
        ok: false,
        error: { code: "RETENTION_POLICY_REQUIRED", status: 409 },
      });
    } finally {
      unbind();
    }
  });

  retentionTest("an inventory that fails or is incomplete refuses with 503 and starts no purge", async () => {
    installRetentionGuards();
    const started = async (id: string) =>
      (await sql<{ started: Date | null }[]>`SELECT purge_started_at AS started FROM grids.bases WHERE id=${id}::uuid`)[0]?.started;
    try {
      const id = await fixture();
      expect((await setPolicy(id, "entry", { revision: 0, minimumDays: 1 }, caller)).ok).toBe(true);
      const failing = await trashBase(id);
      const offline = spyOn(PlatformHost.prototype, "contents").mockRejectedValueOnce(new GridsDbError("Storage offline", "unavailable"));
      try {
        expect(await purgeBase(id, failing.input, caller)).toMatchObject({
          ok: false,
          error: { code: "PURGE_GUARD_UNAVAILABLE", status: 503 },
        });
      } finally {
        offline.mockRestore();
      }
      expect(await started(id)).toBeNull();
      expect((await restoreTrashedBase(id, failing.input, caller)).ok).toBe(true);
      // a base whose incarnation catalog is only partly attributed cannot say which periods apply
      const opened = await openBase(id, caller, "admin");
      if (!opened.ok) throw new Error(opened.error.message);
      await opened.data.store.transaction([{ sql: "UPDATE grids_meta SET value='0' WHERE key='table_lifetimes'" }]);
      const partial = await trashBase(id);
      setSystemTime(new Date(partial.deletedAt + 2 * 86_400_000));
      expect(await purgeBase(id, partial.input, caller)).toMatchObject({
        ok: false,
        error: { code: "PURGE_GUARD_UNAVAILABLE", status: 503 },
      });
      expect(await started(id)).toBeNull();
    } finally {
      unbind();
      setSystemTime();
    }
  });

  retentionTest("the guard reads the periods of every incarnation page, one statement per page, up to a later page's", async () => {
    const id = await fixture();
    const opened = await openBase(id, caller, "admin");
    if (!opened.ok) throw new Error(opened.error.message);
    const store = opened.data.store;
    // pages of one incarnation, in the catalog's order: the disabled period stands on the last of the three
    const order = (await tableLifetimes(store)).entries;
    expect(order).toHaveLength(3);
    const last = order.at(-1)!;
    expect((await setPolicy(id, order[0]!.name, { revision: 0, minimumDays: 1 }, caller)).ok).toBe(true);
    expect((await setPolicy(id, last.name, { revision: 0, minimumDays: 30 }, caller)).ok).toBe(true);
    expect((await setPolicy(id, last.name, { revision: 1, minimumDays: null }, caller)).ok).toBe(true);
    const { input, deletedAt } = await trashBase(id);
    const target = {
      kind: "base" as const,
      baseId: id,
      deletion: { deletionId: input.deletionId, deletedAt: new Date(deletedAt).toISOString(), deletedBy: `account:${anna.id}` },
      contents: async () => ({
        entries: [
          {
            object: id,
            createdAt: null,
            complete: true,
            tables: (page?: { after?: string }) => tableLifetimes(store, { after: page?.after, limit: 1 }),
          },
        ],
        next: null,
      }),
    };
    const meter = await meterSql();
    try {
      await sql.begin(async (tx) => {
        await tx`SELECT id FROM grids.bases WHERE id=${id}::uuid FOR UPDATE`;
        const statements = await meter.during(async () => {
          expect(await retentionBasePurgeGuard(target, { tx, caller })).toMatchObject({
            ok: false,
            error: { code: "RETENTION_POLICY_REQUIRED", status: 409 },
          });
        });
        // holds and whether a policy exists, then the periods of each page of one
        expect(statements).toHaveLength(1 + order.length);
      });
    } finally {
      await meter.close();
    }
  });

  retentionTest("a base without holds or periods is deleted at once, decided in one statement without an inventory", async () => {
    installRetentionGuards();
    try {
      const id = await fixture();
      const { input, deletedAt } = await trashBase(id);
      const meter = await meterSql();
      try {
        await sql.begin(async (tx) => {
          await tx`SELECT id FROM grids.bases WHERE id=${id}::uuid FOR UPDATE`;
          const target = {
            kind: "base" as const,
            baseId: id,
            deletion: { deletionId: input.deletionId, deletedAt: new Date(deletedAt).toISOString(), deletedBy: `account:${anna.id}` },
            contents: async () => {
              throw new Error("A base without periods needs no inventory");
            },
          };
          const statements = await meter.during(async () => {
            expect(await retentionBasePurgeGuard(target, { tx, caller })).toMatchObject({ ok: true });
          });
          expect(statements).toHaveLength(1);
          // no caller, or a deletion time the guard cannot read, refuses
          expect(await retentionBasePurgeGuard(target, { tx })).toMatchObject({ ok: false, error: { status: 503 } });
          expect(
            await retentionBasePurgeGuard({ ...target, deletion: { ...target.deletion, deletedAt: "unknown" } }, { tx, caller }),
          ).toMatchObject({ ok: false, error: { status: 503 } });
        });
      } finally {
        await meter.close();
      }
      expect((await purgeBase(id, input, caller)).ok).toBe(true);
    } finally {
      unbind();
    }
  });

  retentionTest("hold-free backup decisions use one statement and no content inventory", async () => {
    const id = await fixture();
    const meter = await meterSql();
    try {
      await sql.begin(async (tx) => {
        await tx`SELECT id FROM grids.bases WHERE id=${id}::uuid FOR UPDATE`;
        const statements = await meter.during(async () => {
          expect(
            await retentionBackupHoldGuard(
              {
                kind: "base",
                baseId: id,
                operation: "backup_cleanup",
                contents: async () => {
                  throw new Error("Hold-free decisions do not read inventories");
                },
              },
              { tx },
            ),
          ).toMatchObject({ ok: false, error: { code: "CONTENT_CONFIRMATION_REQUIRED" } });
        });
        expect(statements).toHaveLength(1);
      });
    } finally {
      await meter.close();
    }
  });

  retentionTest("HTTP field removal uses the production schema Hold guard, and fails closed when it is unbound", async () => {
    const id = await fixture();
    const body = { id: "body", name: "Body", type: "text" as const };
    const note = { id: "note", name: "Note", type: "text" as const };
    const added = await changeFields(id, "entry", { version: 2, fields: [body, note] }, caller);
    if (!added.ok) throw new Error(added.error.message);
    let version = added.data.schemaVersion;
    const router = new Hono().route("/api/grids/bases", v2BasesApi);
    installPurgeGuard();
    installRecordPurgeGuard(retentionPurgeGuard);
    installSchemaHoldGuard(retentionSchemaHoldGuard);
    try {
      await withPersonalApiKey(anna.id, async (headers) => {
        const removeField = () =>
          router.request(`/api/grids/bases/${id}/tables/entry/fields`, {
            method: "PUT",
            headers: { ...headers, "content-type": "application/json", "x-forwarded-for": uniqueCallerAddress() },
            body: JSON.stringify({ version, fields: [body] }),
          });
        // A normal field deletion still works with the production binding.
        expect((await removeField()).status).toBe(200);
        const restoredField = await changeFields(id, "entry", { version: version + 1, fields: [body, note] }, caller);
        if (!restoredField.ok) throw new Error(restoredField.error.message);
        version = restoredField.data.schemaVersion;
        const created = await createRecord(id, "entry", { body: "Kept", note: "Protected contents" }, caller);
        if (!created.ok) throw new Error(created.error.message);
        const opened = await openBase(id, caller, "admin");
        if (!opened.ok) throw new Error(opened.error.message);
        const original = await opened.data.store.query("SELECT note FROM entry");
        const copies = await new PlatformHost(async () => 64 * 1024 * 1024).copies(id);
        for (const scope of [{ type: "base" as const }, { type: "table" as const, table: "entry", tableId: identity(id, "entry") }]) {
          const held = await createHold(id, { id: testUuid(), scope, reason: "Preserve contents" }, caller);
          if (!held.ok) throw new Error(held.error.message);
          const refusal = await removeField();
          expect(refusal.status).toBe(409);
          expect(await refusal.json()).toMatchObject({ code: "PURGE_HELD" });
          expect(await opened.data.store.query("SELECT note FROM entry")).toEqual(original);
          expect(await new PlatformHost(async () => 64 * 1024 * 1024).copies(id)).toEqual(copies);
          expect((await releaseHold(id, held.data.id, { reason: "Released" }, caller)).ok).toBe(true);
        }
        // A general purge callback cannot accidentally authorize schema destruction.
        installPurgeGuard(async () => ok());
        installSchemaHoldGuard();
        const unavailable = await removeField();
        expect(unavailable.status).toBe(503);
        expect(await unavailable.json()).toMatchObject({ code: "PURGE_GUARD_UNAVAILABLE" });
        expect(await opened.data.store.query("SELECT note FROM entry")).toEqual(original);
        expect(await new PlatformHost(async () => 64 * 1024 * 1024).copies(id)).toEqual(copies);
        installPurgeGuard();
        installSchemaHoldGuard(retentionSchemaHoldGuard);
        const unrelated = await createHold(
          id,
          { id: testUuid(), scope: { type: "table", table: "other", tableId: identity(id, "other") }, reason: "Another table" },
          caller,
        );
        if (!unrelated.ok) throw new Error(unrelated.error.message);
        expect((await removeField()).status).toBe(200);
      });
    } finally {
      installSchemaHoldGuard();
      installRecordPurgeGuard();
      installPurgeGuard();
    }
  });

  retentionTest("HTTP reference retargeting retains IDs, refuses invalid values and respects the production Hold guard", async () => {
    const id = await fixture();
    const body = { id: "body", name: "Body", type: "text" as const };
    const parent = { id: "parent", name: "Parent", type: "reference" as const, table: "other" };
    const added = await changeFields(id, "entry", { version: 2, fields: [body, parent] }, caller);
    if (!added.ok) throw new Error(added.error.message);
    const original = await createRecord(id, "other", { body: "Original target" }, caller);
    if (!original.ok) throw new Error(original.error.message);
    const child = await createRecord(id, "entry", { body: "Kept", parent: original.data.record.id }, caller);
    if (!child.ok) throw new Error(child.error.message);
    const opened = await openBase(id, caller, "admin");
    if (!opened.ok) throw new Error(opened.error.message);
    const router = new Hono().route("/api/grids/bases", v2BasesApi);
    await withPersonalApiKey(anna.id, async (headers) => {
      const retarget = () =>
        router.request(`/api/grids/bases/${id}/tables/entry/fields`, {
          method: "PUT",
          headers: { ...headers, "content-type": "application/json", "x-forwarded-for": uniqueCallerAddress() },
          body: JSON.stringify({ version: added.data.schemaVersion, fields: [body, { ...parent, table: "third" }] }),
        });
      const invalid = await retarget();
      expect(invalid.status).toBe(409);
      expect(await invalid.json()).toMatchObject({ code: "SCHEMA_REFERENCE" });
      expect(await opened.data.store.query("SELECT parent FROM entry")).toEqual([{ parent: original.data.record.id }]);
      const target = await createRecord(id, "third", { body: "New target" }, caller);
      if (!target.ok) throw new Error(target.error.message);
      expect(target.data.record.id).toBe(original.data.record.id);
      const copies = await new PlatformHost(async () => 64 * 1024 * 1024).copies(id);
      for (const scope of [{ type: "base" as const }, { type: "table" as const, table: "entry", tableId: identity(id, "entry") }]) {
        const held = await createHold(id, { id: testUuid(), scope, reason: "Preserve reference meaning" }, caller);
        if (!held.ok) throw new Error(held.error.message);
        const refused = await retarget();
        expect(refused.status).toBe(409);
        expect(await refused.json()).toMatchObject({ code: "PURGE_HELD" });
        expect(await new PlatformHost(async () => 64 * 1024 * 1024).copies(id)).toEqual(copies);
        expect((await releaseHold(id, held.data.id, { reason: "Released" }, caller)).ok).toBe(true);
      }
      installSchemaHoldGuard();
      expect((await retarget()).status).toBe(503);
      installSchemaHoldGuard(retentionSchemaHoldGuard);
      expect((await retarget()).status).toBe(200);
      const [ddl] = await opened.data.store.query("SELECT sql FROM sqlite_schema WHERE name = 'entry'");
      expect(ddl?.sql).toContain('REFERENCES "third"');
      expect(ddl?.sql).not.toContain('REFERENCES "other"');
      expect(await opened.data.store.query("SELECT parent FROM entry")).toEqual([{ parent: target.data.record.id }]);
    });
  });

  const recordHoldGuard = () =>
    installPurgeGuard(async (target, { tx }) => {
      if (target.kind !== "record") return ok();
      const [held] = await tx`SELECT 1 FROM grids.preservation_holds WHERE base_id=${target.baseId}::uuid
      AND released_at IS NULL AND (table_id IS NULL OR table_id=${target.tableId}::uuid) LIMIT 1`;
      return held ? fail({ code: "PURGE_HELD", message: "Held.", status: 409 }) : ok();
    });
  const deletedDraft = async (id: string) => {
    const made = await createRecord(id, "entry", { body: "Preserved audit contents" }, caller);
    if (!made.ok) throw new Error(made.error.message);
    const record = String(made.data.record.id);
    const deleted = await deleteRecord(id, "entry", record, { revision: 0 }, caller);
    if (!deleted.ok) throw new Error(deleted.error.message);
    return record;
  };

  const ReviewPage = z.object({
    generation: z.number(),
    entries: z.array(ExpiredRecordSchema),
    next: z.string().nullable(),
    records: z.number(),
    held: z.number(),
  });
  const selection = (page: { generation: number; entries: ExpiredRecord[] }) => ({
    generation: page.generation,
    items: page.entries.map(({ table, tableId, recordId, revision, deletionId }) => ({ table, tableId, recordId, revision, deletionId })),
  });
  const withRetentionApi = async (
    userId: string,
    run: (request: (path: string, method?: string, body?: unknown) => Promise<Response>) => Promise<void>,
  ) => {
    const router = new Hono().route("/api/grids/bases", v2BasesApi);
    await withPersonalApiKey(userId, (headers) =>
      run(async (path, method = "GET", body) =>
        router.request(`/api/grids/bases${path}`, {
          method,
          headers: { ...headers, "x-forwarded-for": uniqueCallerAddress(), "content-type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
      ),
    );
  };

  retentionTest("table period reads authorize before opening storage", async () => {
    const id = await fixture();
    const opening = spyOn(PlatformHost.prototype, "open");
    try {
      await withRetentionApi(outsider.id, async (request) => {
        expect((await request(`/${id}/retention/tables/entry/policy`)).status).toBe(404);
      });
      expect(opening).not.toHaveBeenCalled();
    } finally {
      opening.mockRestore();
    }
  });

  retentionTest("table period reads leave the base unlocked while storage is waiting", async () => {
    const id = await fixture();
    await withRetentionApi(anna.id, async (request) => {
      const entered = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();
      const original = GridsBase.open;
      const opening = spyOn(GridsBase, "open").mockImplementationOnce(async (...args) => {
        entered.resolve();
        await resume.promise;
        return original(...args);
      });
      const reading = request(`/${id}/retention/tables/entry/policy`);
      try {
        await Promise.race([
          entered.promise,
          reading.then(() => {
            throw new Error("The read did not reach storage");
          }),
        ]);
        await sql.begin(async (tx) => {
          expect(await tx`SELECT id FROM grids.bases WHERE id=${id}::uuid FOR UPDATE NOWAIT`).toHaveLength(1);
        });
      } finally {
        resume.resolve();
        try {
          expect((await reading).status).toBe(200);
        } finally {
          opening.mockRestore();
        }
      }
    });
  });

  retentionTest(
    "table period routes read the active incarnation and require base Manage, revision and identity to set or clear",
    async () => {
      const id = await fixture();
      const path = `/${id}/retention/tables/entry/policy`;
      const input = { tableId: identity(id, "entry"), revision: 0, minimumDays: 30 };
      await withRetentionApi(anna.id, async (request) => {
        expect(await (await request(path)).json()).toEqual({ tableId: input.tableId, schemaVersion: 2, policy: null, editable: true });
        for (const minimumDays of [0, -1, 1.5, 36501]) expect((await request(path, "PUT", { ...input, minimumDays })).status).toBe(400);
        const saved = await request(path, "PUT", input);
        expect(saved.status).toBe(200);
        expect(await saved.json()).toMatchObject({ tableId: input.tableId, minimumDays: 30, revision: 1 });
        expect(await (await request(path)).json()).toMatchObject({ tableId: input.tableId, policy: { minimumDays: 30, revision: 1 } });
        expect((await request(path, "PUT", { ...input, minimumDays: 90 })).status).toBe(409);
        expect((await request(path, "PUT", { ...input, tableId: testUuid(), revision: 1 })).status).toBe(409);
        expect((await request(path.replace("entry", "missing"), "PUT", input)).status).toBe(404);
        const cleared = await request(path, "PUT", { ...input, revision: 1, minimumDays: null });
        expect(cleared.status).toBe(200);
        expect(await cleared.json()).toMatchObject({ minimumDays: null, revision: 2 });
        expect((await request(path, "PUT", { ...input, revision: 1 })).status).toBe(409);
        expect(await (await request(path, "PUT", { ...input, revision: 2, minimumDays: 36500 })).json()).toMatchObject({
          minimumDays: 36500,
          revision: 3,
        });
      });
      for (const permission of ["read", "write"] as const) {
        expect((await grantBaseAccess({ baseId: id, principal: { type: "user", userId: ben.id }, permission, caller })).ok).toBe(true);
        await withRetentionApi(ben.id, async (request) => {
          const read = await request(path);
          expect(read.status).toBe(200);
          expect(await read.json()).toMatchObject({ editable: false });
          expect((await request(path, "PUT", { ...input, revision: 3 })).status).toBe(403);
        });
      }
      await withRetentionApi(outsider.id, async (request) => {
        expect((await request(path)).status).toBe(404);
        expect((await request(path, "PUT", input)).status).toBe(404);
      });
      // A replacement with the same route name never inherits the old policy or accepts its fence.
      const opened = await openBase(id, caller, "admin");
      if (!opened.ok) throw new Error(opened.error.message);
      expect((await removeTable(id, "entry", { version: opened.data.schema.version }, caller)).ok).toBe(true);
      const removed = await openBase(id, caller, "admin");
      if (!removed.ok) throw new Error(removed.error.message);
      const replacement = await addTable(id, { version: removed.data.schema.version, name: "entry" }, caller);
      expect(replacement.ok).toBe(true);
      await withRetentionApi(anna.id, async (request) => {
        const read = await (await request(path)).json();
        expect(read.tableId).not.toBe(input.tableId);
        expect(read.policy).toBeNull();
        expect((await request(path, "PUT", { ...input, revision: 3 })).status).toBe(409);
        expect((await deleteBase(id, caller)).ok).toBe(true);
        expect((await request(path)).status).toBe(404);
        expect((await request(path, "PUT", input)).status).toBe(404);
      });
      expect(await sql`SELECT id FROM audit.events WHERE target_id=${id} AND action='grids.retention.policy.set'`).toHaveLength(3);
    },
  );

  retentionTest("reloading a table period refreshes Manage after a permission refusal", async () => {
    const id = await fixture();
    const path = `/${id}/retention/tables/entry/policy`;
    const granted = await grantBaseAccess({ baseId: id, principal: { type: "user", userId: ben.id }, permission: "admin", caller });
    if (!granted.ok) throw new Error(granted.error.message);
    await withRetentionApi(ben.id, async (request) => {
      expect(await (await request(path)).json()).toMatchObject({ editable: true });
      expect((await updateBaseAccess({ baseId: id, accessId: granted.data.id, permission: "read", caller })).ok).toBe(true);
      expect((await request(path, "PUT", { tableId: identity(id, "entry"), revision: 0, minimumDays: 30 })).status).toBe(403);
      expect(await (await request(path)).json()).toMatchObject({ editable: false, policy: null });
    });
  });

  retentionTest("mounted hold routes preserve Read/Manage, repeatable writes and filtered keyset pages", async () => {
    const id = await fixture();
    const path = `/${id}/retention`;
    const holds = [
      holdInput(),
      { ...holdInput(), scope: { type: "table" as const, table: "entry", tableId: identity(id, "entry") } },
      { ...holdInput(), scope: { type: "table" as const, table: "other", tableId: identity(id, "other") } },
    ];
    await withRetentionApi(anna.id, async (request) => {
      for (const hold of holds) {
        const created = await request(`${path}/holds`, "POST", hold);
        expect(created.status).toBe(200);
        expect(HoldSchema.parse(await created.json())).toMatchObject({ id: hold.id, releasedAt: null });
        expect((await request(`${path}/holds`, "POST", hold)).status).toBe(200);
      }
      // Same timestamp exercises the UUID tie-break; table filtering precedes LIMIT and includes the base hold.
      await sql`UPDATE grids.preservation_holds SET created_at='2026-01-01T12:00:00.123456Z'::timestamptz
        WHERE base_id=${id}::uuid`;
      const filter = `tableId=${identity(id, "entry")}&limit=1`;
      const first = await request(`${path}/holds?${filter}`);
      expect(first.status).toBe(200);
      const a = z.object({ entries: z.array(HoldSchema), next: z.string() }).parse(await first.json());
      const cursorHold = a.entries[0]!;
      expect((await request(`${path}/holds/${cursorHold.id}`, "DELETE", { reason: "Review complete" })).status).toBe(200);
      expect((await request(`${path}/holds/${cursorHold.id}`, "DELETE", { reason: "Review complete" })).status).toBe(200);
      const b = z
        .object({ entries: z.array(HoldSchema), next: z.null() })
        .parse(await (await request(`${path}/holds?${filter}&after=${a.next}`)).json());
      expect([...a.entries, ...b.entries].map((hold) => hold.id).sort()).toEqual(
        holds
          .slice(0, 2)
          .map((hold) => hold.id)
          .sort(),
      );
      const replay = await request(
        `${path}/holds`,
        "POST",
        holds.find((hold) => hold.id === cursorHold.id),
      );
      expect(HoldSchema.parse(await replay.json()).releasedAt).not.toBeNull();
      expect((await request(`${path}/holds?after=invalid`)).status).toBe(400);
      expect((await request(`${path}/holds?limit=1001`)).status).toBe(400);
    });
    for (const permission of ["read", "write"] as const) {
      expect((await grantBaseAccess({ baseId: id, principal: { type: "user", userId: ben.id }, permission, caller })).ok).toBe(true);
      await withRetentionApi(ben.id, async (request) => {
        expect((await request(`${path}/holds`)).status).toBe(200);
        expect((await request(`${path}/records`)).status).toBe(200);
        expect((await request(`${path}/holds`, "POST", holdInput())).status).toBe(403);
        expect((await request(`${path}/holds/${holds[2]!.id}`, "DELETE", { reason: "Cannot release" })).status).toBe(403);
        expect(
          (
            await request(`${path}/destroy`, "POST", {
              generation: 0,
              items: [{ table: "entry", tableId: identity(id, "entry"), recordId: "1", revision: 1, deletionId: testUuid() }],
            })
          ).status,
        ).toBe(403);
      });
    }
    await withRetentionApi(outsider.id, async (request) => {
      expect((await request(`${path}/holds`)).status).toBe(404);
      expect((await request(`${path}/records`)).status).toBe(404);
      expect((await request(`${path}/holds`, "POST", holdInput())).status).toBe(404);
      expect((await request(`${path}/holds/${holds[2]!.id}`, "DELETE", { reason: "Cannot release" })).status).toBe(404);
      expect(
        (
          await request(`${path}/destroy`, "POST", {
            generation: 0,
            items: [{ table: "entry", tableId: identity(id, "entry"), recordId: "1", revision: 1, deletionId: testUuid() }],
          })
        ).status,
      ).toBe(404);
    });
    expect(await sql`SELECT id FROM audit.events WHERE target_id=${id} AND action='grids.retention.hold.create'`).toHaveLength(3);
    expect(await sql`SELECT id FROM audit.events WHERE target_id=${id} AND action='grids.retention.hold.release'`).toHaveLength(1);
  });

  retentionTest("a granted non-owner manager can change holds and destroy, while a deleted base exposes no retention routes", async () => {
    setSystemTime(new Date("2026-12-01T12:00:00Z"));
    installRecordPurgeGuard(retentionPurgeGuard);
    try {
      const id = await fixture();
      await deletedDraft(id);
      expect((await setPolicy(id, "entry", { revision: 0, minimumDays: 1 }, caller)).ok).toBe(true);
      expect((await grantBaseAccess({ baseId: id, principal: { type: "user", userId: ben.id }, permission: "admin", caller })).ok).toBe(
        true,
      );
      setSystemTime(new Date("2026-12-02T12:00:00Z"));
      await withRetentionApi(ben.id, async (request) => {
        const path = `/${id}/retention`;
        const selected = selection(ReviewPage.parse(await (await request(`${path}/records`)).json()));
        expect(selected.items).toHaveLength(1);
        const hold = holdInput();
        expect((await request(`${path}/holds`, "POST", hold)).status).toBe(200);
        expect((await request(`${path}/holds/${hold.id}`, "DELETE", { reason: "Review complete" })).status).toBe(200);
        expect(await (await request(`${path}/destroy`, "POST", selected)).json()).toMatchObject({ entries: [{ result: { ok: true } }] });
        expect((await deleteBase(id, caller)).ok).toBe(true);
        for (const [suffix, method, body] of [
          ["holds", "GET", undefined],
          ["records", "GET", undefined],
          ["holds", "POST", holdInput()],
          [`holds/${hold.id}`, "DELETE", { reason: "Already deleted base" }],
          ["destroy", "POST", selected],
        ] as const)
          expect((await request(`${path}/${suffix}`, method, body)).status).toBe(404);
      });
    } finally {
      setSystemTime();
    }
  });

  retentionTest(
    "a review of more than 1,000 drafts with long titles fits one answer and counts up to its cap",
    async () => {
      setSystemTime(new Date("2026-12-01T12:00:00Z"));
      try {
        const id = await fixture();
        const opened = await openBase(id, caller, "admin");
        if (!opened.ok) throw new Error(opened.error.message);
        const engine = new GridsBase(opened.data.store, opened.data.schema, () => new Date().toISOString());
        const actor = { id: `account:${anna.id}` };
        // 500 characters, each 4 or 6 bytes in rsql's JSON: uncut, a page of 1,000 would need 2.5 MB of one 1 MiB answer
        const long = "😀<".repeat(250);
        // two past the cap, so a count without its limit would read 1,002
        for (let n = 0; n < EXPIRED_COUNT_CAP + 2; n++)
          await engine.delete(actor, "entry", await engine.insert(actor, "entry", { body: long }));
        expect((await setPolicy(id, "entry", { revision: 0, minimumDays: 1 }, caller)).ok).toBe(true);
        expect((await createHold(id, holdInput(), caller)).ok).toBe(true);
        setSystemTime(new Date("2026-12-03T12:00:00Z"));
        const first = await listExpiredRecords(id, { limit: EXPIRED_COUNT_CAP }, caller);
        if (!first.ok) throw new Error(first.error.message);
        expect(first.data.entries).toHaveLength(EXPIRED_COUNT_CAP);
        expect(first.data.entries.every((entry) => Array.from(entry.title).length === 100)).toBe(true);
        // one past the cap: more than 1,000, for the drafts and for the held ones alike
        expect({ records: first.data.records, held: first.data.held }).toEqual({ records: 1001, held: 1001 });
        const second = await listExpiredRecords(id, { limit: EXPIRED_COUNT_CAP, after: first.data.next ?? undefined }, caller);
        if (!second.ok) throw new Error(second.error.message);
        expect(second.data.entries).toHaveLength(2);
        expect({ records: second.data.records, held: second.data.held, next: second.data.next }).toEqual({
          records: 1001,
          held: 1001,
          next: null,
        });
      } finally {
        setSystemTime();
      }
    },
    120_000,
  );

  retentionTest("expired-record HTTP pages seek across tables, preserve the cutoff and bind base/generation", async () => {
    setSystemTime(new Date("2026-12-01T12:00:00Z"));
    try {
      const id = await fixture();
      for (const table of ["entry", "other", "third"]) {
        const made = await createRecord(id, table, table === "other" ? { body: "" } : { body: "Expired draft" }, caller);
        if (!made.ok) throw new Error(made.error.message);
        expect((await deleteRecord(id, table, String(made.data.record.id), { revision: 0 }, caller)).ok).toBe(true);
      }
      expect((await setPolicy(id, "entry", { revision: 0, minimumDays: 1 }, caller)).ok).toBe(true);
      expect((await setPolicy(id, "other", { revision: 0, minimumDays: 1 }, caller)).ok).toBe(true);
      setSystemTime(new Date("2026-12-02T12:00:00Z"));
      await deletedDraft(id); // Not expired at this review's cutoff.
      expect((await createHold(id, holdInput(), caller)).ok).toBe(true);
      await withRetentionApi(anna.id, async (request) => {
        const path = `/${id}/retention/records`;
        const response = await request(`${path}?limit=1`);
        expect(response.status).toBe(200);
        const a = ReviewPage.parse(await response.json());
        // named as the trash names a draft: its first text with a value, from the same read
        expect(a.entries).toMatchObject([
          {
            table: "entry",
            recordId: "1",
            held: true,
            eligibleAt: "2026-12-02T12:00:00.000Z",
            tableLabel: "entry",
            title: "Expired draft",
          },
        ]);
        expect(a.next).not.toBeNull();
        // counted by the first page in the same read: both expired drafts, both kept by the hold on the base
        expect({ records: a.records, held: a.held }).toEqual({ records: 2, held: 2 });
        // A later clock cannot pull a newly expired entry into the middle of this traversal.
        setSystemTime(new Date("2026-12-03T12:00:00Z"));
        const b = ReviewPage.parse(await (await request(`${path}?limit=1&after=${a.next}`)).json());
        // a draft without words takes its table's word and its id, as in the trash
        expect(b.entries).toMatchObject([{ table: "other", recordId: "1", held: true, title: "other 1" }]);
        expect(b.next).toBeNull();
        // a later page names the first page's counts, carried by its cursor
        expect({ records: b.records, held: b.held }).toEqual({ records: 2, held: 2 });
        expect((await request(`${path}?after=invalid`)).status).toBe(400);
        const other = await fixture();
        expect((await request(`/${other}/retention/records?after=${a.next}`)).status).toBe(400);
        await sql`UPDATE grids.bases SET generation=generation+1 WHERE id=${id}::uuid`;
        expect((await request(`${path}?after=${a.next}`)).status).toBe(409);
      });
      const meter = await meterSql();
      try {
        expect(
          await meter.during(async () => {
            const page = await listExpiredRecords(id, { limit: 1 }, caller);
            expect(page.ok && page.data.entries).toHaveLength(1);
          }),
        ).toHaveLength(3); // Authorization, placement and bounded policy/hold state; no per-record SQL.
      } finally {
        await meter.close();
      }
      await withRetentionApi(anna.id, async (request) => {
        const restoring = spyOn(GridsBase, "open").mockRejectedValueOnce(new GridsDbError("Restore in progress", "restoring"));
        try {
          const response = await request(`/${id}/retention/records`);
          expect(response.status).toBe(409);
          expect(await response.json()).toMatchObject({ code: "BASE_RESTORING" });
        } finally {
          restoring.mockRestore();
        }
      });
    } finally {
      setSystemTime();
    }
  });

  retentionTest("reviewed destroy rechecks guards and identities, audits once and returns partial replayable outcomes", async () => {
    setSystemTime(new Date("2026-12-01T12:00:00Z"));
    installRecordPurgeGuard(retentionPurgeGuard);
    try {
      const id = await fixture();
      await deletedDraft(id);
      expect((await setPolicy(id, "entry", { revision: 0, minimumDays: 1 }, caller)).ok).toBe(true);
      setSystemTime(new Date("2026-12-02T12:00:00Z"));
      await withRetentionApi(anna.id, async (request) => {
        const path = `/${id}/retention`;
        const page = ReviewPage.parse(await (await request(`${path}/records`)).json());
        expect(page.entries).toHaveLength(1);
        const selected = selection(page);
        const destroy = () => request(`${path}/destroy`, "POST", selected);
        const refused = async (code: string) => {
          const response = await destroy();
          expect(response.status).toBe(200);
          expect(await response.json()).toMatchObject({ entries: [{ result: { ok: false, error: { code } } }] });
        };
        for (const scope of [{ type: "base" as const }, { type: "table" as const, table: "entry", tableId: identity(id, "entry") }]) {
          const hold = { ...holdInput(), scope };
          expect((await request(`${path}/holds`, "POST", hold)).status).toBe(200);
          await refused("PURGE_HELD");
          expect((await request(`${path}/holds/${hold.id}`, "DELETE", { reason: "Preservation complete" })).status).toBe(200);
        }
        expect((await setPolicy(id, "entry", { revision: 1, minimumDays: 2 }, caller)).ok).toBe(true);
        await refused("RETENTION_PENDING");
        expect((await setPolicy(id, "entry", { revision: 2, minimumDays: null }, caller)).ok).toBe(true);
        await refused("RETENTION_POLICY_REQUIRED");
        expect((await setPolicy(id, "entry", { revision: 3, minimumDays: 1 }, caller)).ok).toBe(true);
        installRecordPurgeGuard();
        await refused("PURGE_GUARD_UNAVAILABLE");
        installRecordPurgeGuard(retentionPurgeGuard);
        for (const changed of [
          { ...selected, generation: selected.generation + 1 },
          { ...selected, items: [{ ...selected.items[0]!, tableId: testUuid() }] },
          { ...selected, items: [{ ...selected.items[0]!, deletionId: testUuid() }] },
          { ...selected, items: [{ ...selected.items[0]!, revision: 0 }] },
        ])
          expect(await (await request(`${path}/destroy`, "POST", changed)).json()).toMatchObject({
            entries: [{ result: { ok: false, error: { code: "RECORD_CHANGED" } } }],
          });
        expect(
          (await request(`${path}/destroy`, "POST", { ...selected, items: Array.from({ length: 21 }, () => selected.items[0]) })).status,
        ).toBe(400);
        expect(await destroyReviewedRecords(id, selected, caller, AbortSignal.abort())).toMatchObject({
          ok: true,
          data: { entries: [{ result: { ok: false, error: { status: 503 } } }] },
        });
        expect(await sql`SELECT id FROM audit.events WHERE target_id=${id} AND action='grids.record.purge'`).toHaveLength(0);
        const recent = await deletedDraft(id);
        const saved = await getTrashedRecord(id, "entry", recent, caller);
        if (!saved.ok) throw new Error(saved.error.message);
        const batch = {
          ...selected,
          items: [
            ...selected.items,
            {
              ...selected.items[0]!,
              recordId: recent,
              revision: Number(saved.data.record.revision),
              deletionId: saved.data.deletion.deletionId,
            },
          ],
        };
        for (let attempt = 0; attempt < 2; attempt++) {
          const response = await request(`${path}/destroy`, "POST", batch);
          expect(response.status).toBe(200);
          expect(await response.json()).toMatchObject({
            entries: [{ result: { ok: true } }, { result: { ok: false, error: { code: "RETENTION_PENDING", status: 409 } } }],
          });
        }
        expect(await sql`SELECT id FROM audit.events WHERE target_id=${id} AND action='grids.record.purge'`).toHaveLength(1);
        const [purged] = await sql<{ actor_uid: string; metadata: Record<string, unknown> }[]>`SELECT actor_uid,metadata
          FROM audit.events WHERE target_id=${id} AND action='grids.record.purge'`;
        expect(purged!.actor_uid).toBe(`service_account:${purged!.metadata.serviceAccountId}`);
        expect(purged!.metadata).toMatchObject({
          tableId: identity(id, "entry"),
          revision: selected.items[0]!.revision,
          minimumDays: 1,
          serviceAccountId: expect.any(String),
          source: "retention_review",
        });
        expect((await getTrashedRecord(id, "entry", selected.items[0]!.recordId, caller)).ok).toBe(false);
        const history = await recordHistory(id, "entry", selected.items[0]!.recordId, {}, caller);
        expect(history.ok && history.data.entries.some((event) => event.before?.body === "Preserved audit contents")).toBe(true);
      });
    } finally {
      setSystemTime();
    }
  });

  retentionTest("an unexpected item throw returns HTTP 200 outcomes, logs the failure and starts no later item", async () => {
    setSystemTime(new Date("2026-12-01T12:00:00Z"));
    installRecordPurgeGuard(retentionPurgeGuard);
    try {
      const id = await fixture();
      for (let i = 0; i < 3; i++) await deletedDraft(id);
      expect((await setPolicy(id, "entry", { revision: 0, minimumDays: 1 }, caller)).ok).toBe(true);
      setSystemTime(new Date("2026-12-02T12:00:00Z"));
      await withRetentionApi(anna.id, async (request) => {
        const path = `/${id}/retention`;
        const selected = selection(ReviewPage.parse(await (await request(`${path}/records`)).json()));
        expect(selected.items).toHaveLength(3);
        const original = audit.record;
        let attempted = 0;
        const writing = spyOn(audit, "record").mockImplementation(async (...args) => {
          if (args[0].action === "grids.record.purge" && ++attempted === 2) throw new Error("audit unavailable");
          return original(...args);
        });
        const warning = spyOn(console, "warn").mockImplementation(() => {});
        try {
          const response = await request(`${path}/destroy`, "POST", selected);
          expect(response.status).toBe(200);
          expect(await response.json()).toMatchObject({
            entries: [
              { result: { ok: true } },
              { result: { ok: false, error: { status: 503 } } },
              { result: { ok: false, error: { status: 503 } } },
            ],
          });
          expect(attempted).toBe(2);
          expect(warning.mock.calls).toContainEqual([
            "[grids:v2-retention-review]",
            "Reviewed destruction failed; no later item was started",
            expect.objectContaining({ baseId: id, recordId: selected.items[1]!.recordId, name: "Error", message: "audit unavailable" }),
          ]);
          expect(await sql`SELECT id FROM audit.events WHERE target_id=${id} AND action='grids.record.purge'`).toHaveLength(1);
          expect(await sql`SELECT row_id FROM grids.record_purges WHERE base_id=${id}::uuid`).toHaveLength(1);
        } finally {
          writing.mockRestore();
          warning.mockRestore();
        }
        const retry = await request(`${path}/destroy`, "POST", selected);
        expect(retry.status).toBe(200);
        expect(await retry.json()).toMatchObject({
          entries: [{ result: { ok: true } }, { result: { ok: true } }, { result: { ok: true } }],
        });
        expect(await sql`SELECT id FROM audit.events WHERE target_id=${id} AND action='grids.record.purge'`).toHaveLength(3);
      });
    } finally {
      setSystemTime();
    }
  });
  const waitForBaseLock = async () => {
    let blocked = false;
    for (let turn = 0; turn < 100 && !blocked; turn++) {
      const [state] = await sql`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
        AND wait_event_type='Lock' AND query LIKE '%grids.bases%FOR UPDATE%') AS blocked`;
      blocked = state!.blocked;
      if (!blocked) await Bun.sleep(20);
    }
    expect(blocked).toBe(true);
  };

  retentionTest("HTTP draft removal enforces the production retention guard and preserves audit images", async () => {
    setSystemTime(new Date("2026-01-01T12:00:00Z"));
    installRecordPurgeGuard(retentionPurgeGuard);
    try {
      const id = await fixture();
      const record = await deletedDraft(id);
      const router = new Hono().route("/api/grids/trash", v2TrashApi);
      await withPersonalApiKey(anna.id, async (headers) => {
        const path = `/api/grids/trash/bases/${id}/tables/entry/records/${record}`;
        const request = (method: "GET" | "DELETE") =>
          router.request(`${path}${method === "DELETE" ? "?revision=1" : ""}`, {
            method,
            headers: { ...headers, "x-forwarded-for": uniqueCallerAddress() },
          });
        const noPolicy = await request("DELETE");
        expect(noPolicy.status).toBe(409);
        expect(await noPolicy.json()).toMatchObject({ code: "RETENTION_POLICY_REQUIRED" });
        expect((await setPolicy(id, "entry", { revision: 0, minimumDays: 1 }, caller)).ok).toBe(true);
        const early = await request("DELETE");
        expect(early.status).toBe(409);
        expect(await early.json()).toMatchObject({ code: "RETENTION_PENDING" });
        setSystemTime(new Date("2026-01-02T12:00:00Z"));
        // Expiry makes the exact draft eligible; it never schedules a removal.
        expect((await request("GET")).status).toBe(200);
        const hold = await createHold(id, holdInput(), caller);
        if (!hold.ok) throw new Error(hold.error.message);
        const held = await request("DELETE");
        expect(held.status).toBe(409);
        expect(await held.json()).toMatchObject({ code: "PURGE_HELD" });
        expect((await releaseHold(id, hold.data.id, { reason: "The case is closed" }, caller)).ok).toBe(true);
        installRecordPurgeGuard();
        const unavailable = await request("DELETE");
        expect(unavailable.status).toBe(503);
        expect(await unavailable.json()).toMatchObject({ code: "PURGE_GUARD_UNAVAILABLE" });
        installRecordPurgeGuard(retentionPurgeGuard);
        expect((await request("DELETE")).status).toBe(200);
        expect((await request("GET")).status).toBe(404);
        const history = await recordHistory(id, "entry", record, {}, caller);
        expect(history.ok && history.data.entries.some((event) => event.before?.body === "Preserved audit contents")).toBe(true);
      });
    } finally {
      installRecordPurgeGuard();
      setSystemTime();
    }
  });

  retentionTest("the record guard has no default, uses the deletion time and admits only the exact expiry boundary or later", async () => {
    setSystemTime(new Date("2026-01-01T12:00:00Z"));
    try {
      const id = await fixture();
      const record = await deletedDraft(id);
      const later = await deletedDraft(id);
      installPurgeGuard(retentionPurgeGuard);
      expect(await purgeRecord(id, "entry", record, { revision: 1 }, caller)).toMatchObject({
        ok: false,
        error: { code: "RETENTION_POLICY_REQUIRED" },
      });
      expect((await setPolicy(id, "entry", { revision: 0, minimumDays: 30 }, caller)).ok).toBe(true);
      setSystemTime(new Date("2026-01-31T11:59:59.999Z"));
      expect(await purgeRecord(id, "entry", record, { revision: 1 }, caller)).toMatchObject({
        ok: false,
        error: { code: "RETENTION_PENDING" },
      });
      expect(await sql`SELECT 1 FROM grids.record_purges WHERE base_id=${id}::uuid`).toHaveLength(0);
      setSystemTime(new Date("2026-01-31T12:00:00Z"));
      expect((await purgeRecord(id, "entry", record, { revision: 1 }, caller)).ok).toBe(true);
      expect(await getTrashedRecord(id, "entry", record, caller)).toMatchObject({ ok: false, error: { status: 404 } });
      const history = await recordHistory(id, "entry", record, {}, caller);
      expect(history.ok && history.data.entries.some((event) => event.before?.body === "Preserved audit contents")).toBe(true);
      setSystemTime(new Date("2026-02-01T12:00:00Z"));
      expect((await purgeRecord(id, "entry", later, { revision: 1 }, caller)).ok).toBe(true);
    } finally {
      installPurgeGuard();
      setSystemTime();
    }
  });

  retentionTest(
    "the record guard includes base and matching table Holds, ignores other tables and pins one decision statement",
    async () => {
      setSystemTime(new Date("2026-01-01T12:00:00Z"));
      try {
        const id = await fixture();
        const record = await deletedDraft(id);
        expect((await setPolicy(id, "entry", { revision: 0, minimumDays: 1 }, caller)).ok).toBe(true);
        const other = { ...holdInput(), scope: { type: "table" as const, table: "other", tableId: identity(id, "other") } };
        const held = { ...holdInput(), scope: { type: "table" as const, table: "entry", tableId: identity(id, "entry") } };
        const whole = holdInput();
        for (const input of [other, held, whole]) expect((await createHold(id, input, caller)).ok).toBe(true);
        setSystemTime(new Date("2026-01-03T12:00:00Z"));
        installPurgeGuard(retentionPurgeGuard);
        const refused = { ok: false, error: { code: "PURGE_HELD", status: 409 } };
        expect(await purgeRecord(id, "entry", record, { revision: 1 }, caller)).toMatchObject(refused);
        expect((await releaseHold(id, held.id, { reason: "Table cleared" }, caller)).ok).toBe(true);
        expect(await purgeRecord(id, "entry", record, { revision: 1 }, caller)).toMatchObject(refused);
        expect((await releaseHold(id, whole.id, { reason: "Base cleared" }, caller)).ok).toBe(true);
        const meter = await meterSql();
        try {
          await sql.begin(async (tx) => {
            await tx`SELECT id FROM grids.bases WHERE id=${id}::uuid FOR UPDATE`;
            const target = {
              kind: "record" as const,
              baseId: id,
              table: "entry",
              tableId: identity(id, "entry"),
              recordId: Number(record),
              revision: 1,
              deletion: { deletionId: testUuid(), deletedAt: "2026-01-01T12:00:00.000Z", deletedBy: `account:${anna.id}` },
            };
            const statements = await meter.during(async () => {
              expect((await retentionPurgeGuard(target, { tx, caller })).ok).toBe(true);
            });
            expect(statements).toHaveLength(1);
            expect(await retentionPurgeGuard(target, { tx })).toMatchObject({ ok: false, error: { status: 503 } });
            expect(
              await retentionPurgeGuard({ ...target, deletion: { ...target.deletion, deletedAt: "unknown" } }, { tx, caller }),
            ).toMatchObject({
              ok: false,
              error: { status: 503 },
            });
          });
        } finally {
          await meter.close();
        }
        expect((await purgeRecord(id, "entry", record, { revision: 1 }, caller)).ok).toBe(true);
        expect(await listHolds(id, { status: "active" }, caller)).toMatchObject({ ok: true, data: { entries: [{ id: other.id }] } });
      } finally {
        installPurgeGuard();
        setSystemTime();
      }
    },
  );

  retentionTest("a Hold committed between purge phases cancels the intent with one denial audit", async () => {
    setSystemTime(new Date("2026-01-01T12:00:00Z"));
    let holding: Promise<void> | undefined;
    try {
      const id = await fixture();
      const record = await deletedDraft(id);
      expect((await setPolicy(id, "entry", { revision: 0, minimumDays: 1 }, caller)).ok).toBe(true);
      setSystemTime(new Date("2026-01-03T12:00:00Z"));
      installRecordPurgeGuard(retentionPurgeGuard);
      const hold = holdInput();
      const original = audit.record;
      const writing = spyOn(audit, "record").mockImplementation(async (...args) => {
        await original(...args);
        if (args[0].action !== "grids.record.purge" || args[0].outcome !== "allowed") return;
        // Normal Hold admission rejects pending intents. Seed one behind phase one's lock to test the defensive recheck.
        holding = sql.begin(async (tx) => {
          await tx`SELECT id FROM grids.bases WHERE id=${id}::uuid FOR UPDATE`;
          expect(await tx`SELECT 1 FROM grids.record_purges WHERE base_id=${id}::uuid AND completed_at IS NULL`).toHaveLength(1);
          await tx`INSERT INTO grids.preservation_holds(id,base_id,reason,created_by)
            VALUES(${hold.id}::uuid,${id}::uuid,${hold.reason},${`account:${anna.id}`})`;
        });
        await waitForBaseLock();
      });
      try {
        const result = await purgeRecord(id, "entry", record, { revision: 1 }, caller);
        await holding;
        expect(result).toMatchObject({ ok: false, error: { code: "PURGE_HELD", status: 409 } });
        expect(await sql`SELECT 1 FROM grids.record_purges WHERE base_id=${id}::uuid`).toHaveLength(0);
        expect((await getTrashedRecord(id, "entry", record, caller)).ok).toBe(true);
        const events = await sql`SELECT outcome,reason,error_code,error_message,actor_user_id,actor_uid,metadata
          FROM audit.events WHERE target_id=${id} AND action='grids.record.purge' ORDER BY id`;
        expect(events).toHaveLength(2);
        expect(events[0]).toMatchObject({ outcome: "allowed" });
        if (result.ok) throw new Error("Expected the preservation hold to refuse removal");
        expect(events[1]).toMatchObject({
          outcome: "denied",
          reason: result.error.message,
          error_code: "PURGE_HELD",
          error_message: result.error.message,
          actor_user_id: anna.id,
          actor_uid: `account:${anna.id}`,
          metadata: { table: "entry", record, revision: 1, deletionId: events[0]!.metadata.deletionId },
        });
        expect(await purgeRecord(id, "entry", record, { revision: 1 }, caller)).toMatchObject({
          ok: false,
          error: { code: "PURGE_HELD" },
        });
        expect(await sql`SELECT 1 FROM audit.events WHERE target_id=${id} AND action='grids.record.purge'`).toHaveLength(2);
        expect((await restoreRecord(id, "entry", record, { revision: 1 }, caller)).ok).toBe(true);
      } finally {
        writing.mockRestore();
      }
    } finally {
      try {
        await holding;
      } finally {
        setSystemTime();
      }
    }
  });

  retentionTest(
    "a pending record removal rechecks an extended or disabled policy and never grants base or backup destruction",
    async () => {
      setSystemTime(new Date("2026-01-01T12:00:00Z"));
      try {
        const id = await fixture();
        const record = await deletedDraft(id);
        expect((await setPolicy(id, "entry", { revision: 0, minimumDays: 1 }, caller)).ok).toBe(true);
        setSystemTime(new Date("2026-01-03T12:00:00Z"));
        installPurgeGuard(retentionPurgeGuard);
        const removing = spyOn(GridsBase.prototype, "purge").mockRejectedValueOnce(new GridsDbError("Storage offline", "unavailable"));
        try {
          expect(await purgeRecord(id, "entry", record, { revision: 1 }, caller)).toMatchObject({ ok: false, error: { status: 503 } });
        } finally {
          removing.mockRestore();
        }
        expect((await setPolicy(id, "entry", { revision: 1, minimumDays: 10 }, caller)).ok).toBe(true);
        const originalAudit = audit.record;
        const denialAudit = spyOn(audit, "record").mockImplementation(async (...args) => {
          if (args[0].action === "grids.record.purge" && args[0].outcome === "denied")
            throw new GridsDbError("Audit offline", "unavailable");
          return originalAudit(...args);
        });
        try {
          expect(await purgeRecord(id, "entry", record, { revision: 1 }, caller)).toMatchObject({ ok: false, error: { status: 503 } });
          expect(await sql`SELECT 1 FROM grids.record_purges WHERE base_id=${id}::uuid`).toHaveLength(1);
          expect(
            await sql<{ outcome: string }[]>`SELECT outcome FROM audit.events WHERE target_id=${id} AND action='grids.record.purge'`,
          ).toEqual([{ outcome: "allowed" }]);
        } finally {
          denialAudit.mockRestore();
        }
        expect(await purgeRecord(id, "entry", record, { revision: 1 }, caller)).toMatchObject({
          ok: false,
          error: { code: "RETENTION_PENDING" },
        });
        expect(await sql`SELECT 1 FROM grids.record_purges WHERE base_id=${id}::uuid`).toHaveLength(0);
        expect(
          await sql<{ outcome: string; error_code: string | null }[]>`SELECT outcome,error_code
            FROM audit.events WHERE target_id=${id} AND action='grids.record.purge' ORDER BY id`,
        ).toEqual([
          { outcome: "allowed", error_code: null },
          { outcome: "denied", error_code: "RETENTION_PENDING" },
        ]);
        const held = await createHold(id, holdInput(), caller);
        expect(held.ok).toBe(true);
        expect((await restoreRecord(id, "entry", record, { revision: 1 }, caller)).ok).toBe(true);
        if (!held.ok) throw new Error(held.error.message);
        expect((await releaseHold(id, held.data.id, { reason: "Continue the test" }, caller)).ok).toBe(true);
        expect((await deleteRecord(id, "entry", record, { revision: 2 }, caller)).ok).toBe(true);
        expect((await setPolicy(id, "entry", { revision: 2, minimumDays: 1 }, caller)).ok).toBe(true);
        setSystemTime(new Date("2026-01-05T12:00:00Z"));
        const secondFailure = spyOn(GridsBase.prototype, "purge").mockRejectedValueOnce(new GridsDbError("Storage offline", "unavailable"));
        try {
          expect(await purgeRecord(id, "entry", record, { revision: 3 }, caller)).toMatchObject({ ok: false, error: { status: 503 } });
        } finally {
          secondFailure.mockRestore();
        }
        expect((await setPolicy(id, "entry", { revision: 3, minimumDays: null }, caller)).ok).toBe(true);
        expect(await purgeRecord(id, "entry", record, { revision: 3 }, caller)).toMatchObject({
          ok: false,
          error: { code: "RETENTION_POLICY_REQUIRED" },
        });
        expect((await getTrashedRecord(id, "entry", record, caller)).ok).toBe(true);
        expect(await sql`SELECT 1 FROM grids.record_purges WHERE base_id=${id}::uuid`).toHaveLength(0);
        expect(
          await sql<{ outcome: string; error_code: string | null }[]>`SELECT outcome,error_code
            FROM audit.events WHERE target_id=${id} AND action='grids.record.purge' ORDER BY id`,
        ).toEqual([
          { outcome: "allowed", error_code: null },
          { outcome: "denied", error_code: "RETENTION_PENDING" },
          { outcome: "allowed", error_code: null },
          { outcome: "denied", error_code: "RETENTION_POLICY_REQUIRED" },
        ]);
        expect((await createHold(id, holdInput(), caller)).ok).toBe(true);
        expect((await restoreRecord(id, "entry", record, { revision: 3 }, caller)).ok).toBe(true);
        await sql.begin(async (tx) => {
          await tx`SELECT id FROM grids.bases WHERE id=${id}::uuid FOR UPDATE`;
          const target = { kind: "base" as const, baseId: id, contents: async () => ({ entries: [], next: null }) };
          const deletion = { deletionId: testUuid(), deletedAt: "2026-01-01T12:00:00.000Z", deletedBy: `account:${anna.id}` };
          expect(await retentionPurgeGuard({ ...target, deletion }, { tx, caller })).toMatchObject({
            ok: false,
            error: { code: "PURGE_GUARD_UNAVAILABLE", status: 503 },
          });
          for (const operation of ["backup_restore", "backup_cleanup"] as const)
            expect(await retentionPurgeGuard({ ...target, operation }, { tx, caller })).toMatchObject({
              ok: false,
              error: { code: "PURGE_GUARD_UNAVAILABLE", status: 503 },
            });
        });
      } finally {
        installPurgeGuard();
        setSystemTime();
      }
    },
  );

  retentionTest("a Hold that wins the base lock fences record purge before its intent", async () => {
    const id = await fixture();
    const record = await deletedDraft(id);
    recordHoldGuard();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const original = audit.record;
    const writing = spyOn(audit, "record").mockImplementation(async (...args) => {
      if (args[0].action === "grids.retention.hold.create") {
        entered.resolve();
        await release.promise;
      }
      return original(...args);
    });
    const holding = createHold(id, holdInput(), caller);
    let purging: ReturnType<typeof purgeRecord> | undefined;
    try {
      await entered.promise;
      purging = purgeRecord(id, "entry", record, { revision: 1 }, caller);
      await waitForBaseLock();
      release.resolve();
      expect((await holding).ok).toBe(true);
      expect(await purging).toMatchObject({ ok: false, error: { code: "PURGE_HELD" } });
      expect(await sql`SELECT 1 FROM grids.record_purges WHERE base_id=${id}::uuid`).toHaveLength(0);
      expect((await getTrashedRecord(id, "entry", record, caller)).ok).toBe(true);
    } finally {
      release.resolve();
      await holding;
      await purging;
      writing.mockRestore();
      installPurgeGuard();
    }
  });

  retentionTest("an in-flight purge refuses affected new Holds until completion and retains audit images", async () => {
    const id = await fixture();
    const record = await deletedDraft(id);
    recordHoldGuard();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const removing = spyOn(GridsBase.prototype, "purge").mockImplementation(async () => {
      entered.resolve();
      await release.promise;
      throw new GridsDbError("Storage offline", "unavailable");
    });
    const input = holdInput();
    const purging = purgeRecord(id, "entry", record, { revision: 1 }, caller);
    let holding: ReturnType<typeof createHold> | undefined;
    try {
      await entered.promise;
      holding = createHold(id, input, caller);
      await waitForBaseLock();
      release.resolve();
      expect(await purging).toMatchObject({ ok: false, error: { status: 503 } });
      expect(await holding).toMatchObject({ ok: false, error: { code: "PURGE_IN_PROGRESS", status: 409 } });
      expect(
        await createHold(id, { ...holdInput(), scope: { type: "table", table: "entry", tableId: identity(id, "entry") } }, caller),
      ).toMatchObject({ ok: false, error: { code: "PURGE_IN_PROGRESS" } });
      expect(await sql`SELECT 1 FROM grids.preservation_holds WHERE base_id=${id}::uuid`).toHaveLength(0);
      expect(await sql`SELECT 1 FROM audit.events WHERE target_id=${id} AND action='grids.retention.hold.create'`).toHaveLength(0);
      expect(
        (await createHold(id, { ...holdInput(), scope: { type: "table", table: "other", tableId: identity(id, "other") } }, caller)).ok,
      ).toBe(true);
    } finally {
      release.resolve();
      await purging;
      await holding;
      removing.mockRestore();
    }
    try {
      expect((await purgeRecord(id, "entry", record, { revision: 1 }, caller)).ok).toBe(true);
      expect(await getTrashedRecord(id, "entry", record, caller)).toMatchObject({ ok: false, error: { status: 404 } });
      const history = await recordHistory(id, "entry", record, {}, caller);
      expect(history.ok && history.data.entries.some((event) => event.before?.body === "Preserved audit contents")).toBe(true);
      expect((await createHold(id, input, caller)).ok).toBe(true);
      expect((await createHold(id, input, caller)).ok).toBe(true);
      expect(await sql`SELECT 1 FROM grids.preservation_holds WHERE id=${input.id}::uuid`).toHaveLength(1);
    } finally {
      installPurgeGuard();
    }
  });

  retentionTest(
    "remove and add with the same name inherits neither policy nor hold history, and restore selects its original policy",
    async () => {
      const id = await fixture();
      const first = identity(id, "entry");
      const held = { ...holdInput(), scope: { type: "table" as const, table: "entry", tableId: first } };
      expect((await setPolicy(id, "entry", { revision: 0, minimumDays: 30 }, caller)).ok).toBe(true);
      expect((await createHold(id, held, caller)).ok).toBe(true);
      expect((await releaseHold(id, held.id, { reason: "Allow schema replacement" }, caller)).ok).toBe(true);
      expect((await removeTable(id, "entry", { version: 2 }, caller)).ok).toBe(true);
      const added = await addTable(id, { version: 3, name: "entry" }, caller);
      expect(added).toMatchObject({ ok: true, data: { id: "entry" } });
      const opened = await openBase(id, caller, "admin");
      if (!opened.ok) throw new Error(opened.error.message);
      const second = await activeTableIdentity(opened.data.store, "entry");
      expect(second).not.toBe(first);
      expect(await getRetentionPolicy(id, second, caller)).toMatchObject({ ok: true, data: null });
      expect(await getRetentionPolicy(id, first, caller)).toMatchObject({ ok: true, data: { tableId: first, minimumDays: 30 } });
      expect(await listHolds(id, { tableId: second, status: "all" }, caller)).toMatchObject({ ok: true, data: { entries: [] } });
      expect(await listHolds(id, { tableId: first, status: "all" }, caller)).toMatchObject({
        ok: true,
        data: { entries: [{ id: held.id, scope: { tableId: first } }] },
      });
      expect(await createHold(id, { ...held, id: testUuid() }, caller)).toMatchObject({ ok: false, error: { status: 409 } });
      expect(await setRetentionPolicy(id, "entry", { tableId: first, revision: 1, minimumDays: 1 }, caller)).toMatchObject({
        ok: false,
        error: { status: 409 },
      });
      expect(await createHold(id, { ...held, scope: { ...held.scope, tableId: second } }, caller)).toMatchObject({
        ok: false,
        error: { status: 409 },
      });
      expect(await createHold(id, held, caller)).toMatchObject({
        ok: true,
        data: { scope: { tableId: first }, releasedAt: expect.any(String) },
      });
      expect((await setRetentionPolicy(id, "entry", { tableId: second, revision: 0, minimumDays: 60 }, caller)).ok).toBe(true);
      expect((await restoreBackup(id, { version: 4, before: 3 }, caller)).ok).toBe(true);
      const restored = await openBase(id, caller, "admin");
      if (!restored.ok) throw new Error(restored.error.message);
      expect(await activeTableIdentity(restored.data.store, "entry")).toBe(first);
      expect(await setRetentionPolicy(id, "entry", { tableId: second, revision: 1, minimumDays: 1 }, caller)).toMatchObject({
        ok: false,
        error: { status: 409 },
      });
      expect(await getRetentionPolicy(id, first, caller)).toMatchObject({ ok: true, data: { minimumDays: 30, revision: 1 } });
      expect(await getRetentionPolicy(id, second, caller)).toMatchObject({ ok: true, data: { minimumDays: 60, revision: 1 } });
    },
  );

  retentionTest("table identities cannot cross bases or fall back to a reused name", async () => {
    const id = await fixture(),
      other = await fixture();
    const tableId = identity(id, "entry");
    expect((await setPolicy(id, "entry", { revision: 0, minimumDays: 30 }, caller)).ok).toBe(true);
    expect(await getRetentionPolicy(other, tableId, caller)).toMatchObject({ ok: true, data: null });
    expect(await setRetentionPolicy(other, "entry", { tableId, revision: 0, minimumDays: 30 }, caller)).toMatchObject({
      ok: false,
      error: { status: 409 },
    });
    expect(await createHold(other, { ...holdInput(), scope: { type: "table", table: "entry", tableId } }, caller)).toMatchObject({
      ok: false,
      error: { status: 409 },
    });
    expect(await getRetentionPolicy(id, "entry", caller)).toMatchObject({ ok: false, error: { status: 400 } });
    expect(await createHold(id, { ...holdInput(), scope: { type: "table", table: "entry", tableId: "entry" } }, caller)).toMatchObject({
      ok: false,
      error: { status: 400 },
    });
    expect((await setRetentionPolicy(id, "entry", { tableId: tableId.toUpperCase(), revision: 1, minimumDays: 60 }, caller)).ok).toBe(true);
    expect(await getRetentionPolicy(id, tableId, caller)).toMatchObject({ ok: true, data: { tableId, minimumDays: 60, revision: 2 } });
  });

  retentionTest("an unavailable incarnation reader never commits a table policy or hold", async () => {
    const id = await fixture();
    const reader = spyOn(lifetimes, "activeTableIdentity").mockRejectedValue(new GridsDbError("unavailable incarnation", "unavailable"));
    try {
      expect(await setPolicy(id, "entry", { revision: 0, minimumDays: 30 }, caller)).toMatchObject({ ok: false, error: { status: 503 } });
      expect(
        await createHold(id, { ...holdInput(), scope: { type: "table", table: "entry", tableId: identity(id, "entry") } }, caller),
      ).toMatchObject({ ok: false, error: { status: 503 } });
    } finally {
      reader.mockRestore();
    }
    expect(await getPolicy(id, "entry", caller)).toMatchObject({ ok: true, data: null });
    expect(await listHolds(id, { status: "all" }, caller)).toMatchObject({ ok: true, data: { entries: [] } });
  });

  retentionTest("transport errors are unavailable, but programming errors escape the incarnation check", async () => {
    const id = await fixture();
    const reader = spyOn(lifetimes, "activeTableIdentity").mockRejectedValue(new RsqlTransportError("rsql_timeout"));
    try {
      expect(await setPolicy(id, "entry", { revision: 0, minimumDays: 30 }, caller)).toMatchObject({ ok: false, error: { status: 503 } });
      reader.mockRejectedValue(new TypeError("broken incarnation reader"));
      await expect(setPolicy(id, "entry", { revision: 0, minimumDays: 30 }, caller)).rejects.toThrow("broken incarnation reader");
    } finally {
      reader.mockRestore();
    }
    expect(await getPolicy(id, "entry", caller)).toMatchObject({ ok: true, data: null });
  });

  retentionTest("an active table hold refuses catalog-less and partial backups before a restore can backfill identities", async () => {
    const host = new PlatformHost(async () => GRIDS_RSQL_BUDGETS.resultBytes * 64);
    for (const shape of ["missing", "partial"] as const) {
      const id = await fixture();
      const tableId = identity(id, "entry");
      expect((await removeTable(id, "third", { version: 2 }, caller)).ok).toBe(true);
      const opened = await openBase(id, caller, "admin");
      if (!opened.ok) throw new Error(opened.error.message);
      const backup = await currentBackup(opened.data.store);
      if (!backup) throw new Error("Missing fixture backup");
      const target = await host.open(backup);
      await target.transaction(
        shape === "missing"
          ? [
              { sql: "DROP TRIGGER grids_table_lifetimes_schema" },
              { sql: "DROP TABLE grids_table_lifetimes" },
              { sql: "DELETE FROM grids_meta WHERE key = 'table_lifetimes'" },
            ]
          : [{ sql: "UPDATE grids_meta SET value = '0' WHERE key = 'table_lifetimes'" }],
      );
      const held = { ...holdInput(), scope: { type: "table" as const, table: "entry", tableId } };
      expect((await createHold(id, held, caller)).ok).toBe(true);
      const [before] = await sql`SELECT generation,object FROM grids.bases WHERE id=${id}::uuid`;
      expect(await restoreBackup(id, { version: 3, before: 3 }, caller)).toMatchObject({
        ok: false,
        error: { status: 409, code: "PURGE_HELD" },
      });
      expect((await sql`SELECT generation,object FROM grids.bases WHERE id=${id}::uuid`)[0]).toEqual(before);
      expect(await activeTableIdentity(opened.data.store, "entry")).toBe(tableId);
      expect(await listHolds(id, { tableId }, caller)).toMatchObject({ ok: true, data: { entries: [{ id: held.id }] } });
      expect((await releaseHold(id, held.id, { reason: "Release before legacy restore" }, caller)).ok).toBe(true);
      expect(await restoreBackup(id, { version: 3, before: 3 }, caller)).toMatchObject({ ok: true, data: { schemaVersion: 4 } });
    }
  });

  retentionTest("HTTP backup restore refuses every active Hold, and a released Hold leaves the normal restore available", async () => {
    const id = await fixture();
    const tableId = identity(id, "entry");
    expect((await removeTable(id, "third", { version: 2 }, caller)).ok).toBe(true);
    const router = new Hono().route("/api/grids/bases", v2BasesApi);
    const host = new PlatformHost(async () => GRIDS_RSQL_BUDGETS.resultBytes * 64);
    const copies = await host.copies(id);
    const [before] = await sql`SELECT generation,object FROM grids.bases WHERE id=${id}::uuid`;
    installRecordPurgeGuard(retentionPurgeGuard);
    try {
      await withPersonalApiKey(anna.id, async (headers) => {
        const restore = () =>
          router.request(`/api/grids/bases/${id}/restore`, {
            method: "POST",
            headers: { ...headers, "content-type": "application/json", "x-forwarded-for": uniqueCallerAddress() },
            body: JSON.stringify({ version: 3, before: 3 }),
          });
        // The target has a complete catalog, including the held UUID. Restoring is
        // still refused conservatively; the check does not guess which values survive.
        for (const scope of [{ type: "base" as const }, { type: "table" as const, table: "entry", tableId }]) {
          const held = await createHold(id, { ...holdInput(), scope }, caller);
          if (!held.ok) throw new Error(held.error.message);
          const refused = await restore();
          expect(refused.status).toBe(409);
          expect(await refused.json()).toMatchObject({ code: "PURGE_HELD" });
          expect((await sql`SELECT generation,object FROM grids.bases WHERE id=${id}::uuid`)[0]).toEqual(before);
          expect(await host.copies(id)).toEqual(copies);
          expect((await releaseHold(id, held.data.id, { reason: "Release before restoring" }, caller)).ok).toBe(true);
        }
        expect((await restore()).status).toBe(200);
      });
    } finally {
      installRecordPurgeGuard();
    }
    const restored = await openBase(id, caller, "admin");
    if (!restored.ok) throw new Error(restored.error.message);
    expect(await activeTableIdentity(restored.data.store, "entry")).toBe(tableId);
    expect((await deleteBase(id, caller)).ok).toBe(true);
    expect(await listHolds(id, {}, caller)).toMatchObject({ ok: false, error: { status: 404 } });
    expect(await getRetentionPolicy(id, tableId, caller)).toMatchObject({ ok: false, error: { status: 404 } });
  });

  retentionTest("binding record retention leaves backup cleanup and the existing base-purge guard unchanged", async () => {
    const id = await fixture();
    expect((await removeTable(id, "third", { version: 2 }, caller)).ok).toBe(true);
    const opened = await openBase(id, caller, "admin");
    if (!opened.ok) throw new Error(opened.error.message);
    const spare = await opened.data.store.duplicate("unreferenced");
    const backup = await currentBackup(opened.data.store);
    if (!backup) throw new Error("Missing fixture backup");
    const host = new PlatformHost(async () => GRIDS_RSQL_BUDGETS.resultBytes * 64);
    expect(await host.copies(id)).toContain(spare.name);
    installRecordPurgeGuard(retentionPurgeGuard);
    try {
      // Binding record decisions does not replace the backup confirmation guard.
      await cleanBaseBackups(id, undefined, caller);
      expect(await host.copies(id)).toEqual([spare.name, backup].sort());
      expect((await deleteBase(id, caller)).ok).toBe(true);
      const trashed = await getTrashedBase(id, caller);
      if (!trashed.ok) throw new Error(trashed.error.message);
      const input = { deletionId: trashed.data.deletion.deletionId };
      expect(await purgeBase(id, input, caller)).toMatchObject({ ok: false, error: { code: "PURGE_GUARD_UNAVAILABLE", status: 503 } });
      // An existing base-purge binding is independent too: the record-only
      // decision would refuse this target if startup accidentally replaced it.
      installPurgeGuard(async () => ok());
      expect((await purgeBase(id, input, caller)).ok).toBe(true);
    } finally {
      installRecordPurgeGuard();
      installPurgeGuard();
    }
  });

  retentionTest("one table period has no default, disables without losing its revision, and rejects stale writes", async () => {
    const id = await fixture();
    expect(await getPolicy(id, "entry", caller)).toMatchObject({ ok: true, data: null });
    expect(await listRetentionPolicies(id, {}, caller)).toMatchObject({ ok: true, data: { entries: [], next: null } });
    const first = await setPolicy(id, "entry", { revision: 0, minimumDays: 30 }, caller);
    expect(first).toMatchObject({ ok: true, data: { table: "entry", minimumDays: 30, revision: 1, updatedBy: `account:${anna.id}` } });
    expect(await getPolicy(id, "other", caller)).toMatchObject({ ok: true, data: null });
    expect(await setPolicy(id, "entry", { revision: 1, minimumDays: null }, caller)).toMatchObject({
      ok: true,
      data: { minimumDays: null, revision: 2 },
    });
    expect(await setPolicy(id, "entry", { revision: 0, minimumDays: 1 }, caller)).toMatchObject({
      ok: false,
      error: { status: 409 },
    });
    expect(await setPolicy(id, "entry", { revision: 2, minimumDays: 60 }, caller)).toMatchObject({
      ok: true,
      data: { minimumDays: 60, revision: 3 },
    });
    expect(await setPolicy(id, "missing", { revision: 0, minimumDays: 30 }, caller)).toMatchObject({
      ok: false,
      error: { status: 404 },
    });
    for (const minimumDays of [0, -1, 0.5, 36_501])
      expect(await setPolicy(id, "other", { revision: 0, minimumDays }, caller)).toMatchObject({
        ok: false,
        error: { status: 400 },
      });
  });

  retentionTest("readers and writers see the settings but only managers can change policies or holds", async () => {
    const id = await fixture();
    const hold = holdInput();
    expect((await createHold(id, hold, caller)).ok).toBe(true);
    for (const permission of ["read", "write"] as const) {
      const grant = await grantBaseAccess({ baseId: id, principal: { type: "user", userId: ben.id }, permission, caller });
      expect(grant.ok).toBe(true);
      expect((await listHolds(id, {}, callerOf(ben))).ok).toBe(true);
      expect((await getPolicy(id, "entry", callerOf(ben))).ok).toBe(true);
      expect(await setPolicy(id, "entry", { revision: 0, minimumDays: 30 }, callerOf(ben))).toMatchObject({
        ok: false,
        error: { status: 403 },
      });
      expect(await createHold(id, holdInput(), callerOf(ben))).toMatchObject({ ok: false, error: { status: 403 } });
      expect(await releaseHold(id, hold.id, { reason: "Not mine" }, callerOf(ben))).toMatchObject({ ok: false, error: { status: 403 } });
    }
    expect(await listHolds(id, {}, callerOf(outsider))).toMatchObject({ ok: false, error: { status: 404 } });
    expect(await listRetentionPolicies(id, {}, callerOf(outsider))).toMatchObject({ ok: false, error: { status: 404 } });
    expect(await createHold(testUuid(), holdInput(), caller)).toMatchObject({ ok: false, error: { status: 404 } });
  });

  retentionTest("hold create and release replay safely, keep both reasons and never reactivate a released ID", async () => {
    const id = await fixture(),
      input = holdInput();
    const first = await createHold(id, input, caller);
    expect(first.ok).toBe(true);
    expect(await createHold(id, input, caller)).toEqual(first);
    expect(await createHold(id.toUpperCase(), input, caller)).toEqual(first);
    expect(await createHold(id, { ...input, reason: "Different request" }, caller)).toMatchObject({ ok: false, error: { status: 409 } });
    const released = await releaseHold(id, input.id, { reason: "Case closed" }, caller);
    expect(released).toMatchObject({
      ok: true,
      data: { reason: input.reason, createdBy: `account:${anna.id}`, releaseReason: "Case closed", releasedBy: `account:${anna.id}` },
    });
    expect(await releaseHold(id, input.id, { reason: "Case closed" }, caller)).toEqual(released);
    expect(await releaseHold(id, input.id, { reason: "Rewrite history" }, caller)).toMatchObject({ ok: false, error: { status: 409 } });
    expect(await createHold(id, input, caller)).toEqual(released);
    expect(await listHolds(id, {}, caller)).toMatchObject({ ok: true, data: { entries: [] } });
    const all = await listHolds(id, { status: "released" }, caller);
    expect(all.ok && all.data.entries).toHaveLength(1);
    const [events] = await sql<
      { n: number }[]
    >`SELECT count(*)::int AS n FROM audit.events WHERE target_id=${id} AND action LIKE 'grids.retention.hold.%'`;
    expect(events?.n).toBe(2);
    // No broker is bound in this suite: the domain commits with durable, content-free invalidations pending.
    const pending = await sql<{ payload: unknown }[]>`SELECT payload FROM events.outbox WHERE app_id='grids' AND kind='live'
      AND ordering_key=${`base:${id}`} AND payload->'d'->>'type'='retention.changed'`;
    expect(pending).toEqual(Array.from({ length: 2 }, () => ({ payload: { v: 1, k: `base:${id}`, d: { type: "retention.changed" } } })));
    const withExpiry = { ...holdInput(), expiresAt: "2027-01-01T00:00:00Z" };
    expect(await createHold(id, withExpiry, caller)).toMatchObject({ ok: false, error: { status: 400 } });
    expect(await createHold(id, { ...holdInput(), reason: "  " }, caller)).toMatchObject({ ok: false, error: { status: 400 } });
  });

  retentionTest("lists use bounded exclusive cursors, filter before LIMIT and include base holds for a table", async () => {
    const id = await fixture();
    for (const table of ["entry", "other", "third"])
      expect((await setPolicy(id, table, { revision: 0, minimumDays: 20 }, caller)).ok).toBe(true);
    const first = await listRetentionPolicies(id, { limit: 2 }, caller);
    if (!first.ok || !first.data.next) throw new Error("Missing policy cursor");
    const ordered = [...identities.get(id)!.entries()].sort((a, b) => a[1].localeCompare(b[1]));
    expect(first.data.entries.map((p) => p.tableId)).toEqual(ordered.slice(0, 2).map(([, tableId]) => tableId));
    // Removing the cursor's row does not make the next page depend on its continued existence.
    await sql`DELETE FROM grids.retention_policies WHERE base_id=${id}::uuid AND table_id=${first.data.entries[1]!.tableId}::uuid`;
    expect(await listRetentionPolicies(id, { after: first.data.next, limit: 2 }, caller)).toMatchObject({
      ok: true,
      data: { entries: [{ tableId: ordered[2]![1] }], next: null },
    });
    expect(await listRetentionPolicies(await fixture(), { after: first.data.next }, caller)).toMatchObject({
      ok: false,
      error: { status: 400 },
    });
    expect(await listHolds(id, { after: first.data.next }, caller)).toMatchObject({ ok: false, error: { status: 400 } });
    for (const limit of [0, 1001]) expect(await listHolds(id, { limit }, caller)).toMatchObject({ ok: false, error: { status: 400 } });
    expect(await listHolds(id, { after: "not-a-cursor" }, caller)).toMatchObject({ ok: false, error: { status: 400 } });
    const baseHold = holdInput(),
      tableHold = { ...holdInput(), scope: { type: "table" as const, table: "entry", tableId: identity(id, "entry") } };
    for (const input of [
      baseHold,
      tableHold,
      { ...holdInput(), scope: { type: "table" as const, table: "other", tableId: identity(id, "other") } },
    ])
      expect((await createHold(id, input, caller)).ok).toBe(true);
    expect(await createHold(id, { ...holdInput(), scope: { type: "table", table: "missing", tableId: testUuid() } }, caller)).toMatchObject(
      {
        ok: false,
        error: { status: 404 },
      },
    );
    const a = await listHolds(id, { tableId: identity(id, "entry"), limit: 1 }, caller);
    if (!a.ok || !a.data.next) throw new Error("Missing hold cursor");
    await releaseHold(id, a.data.entries[0]!.id, { reason: "Release cursor row" }, caller);
    const b = await listHolds(id, { tableId: identity(id, "entry"), limit: 1, after: a.data.next }, caller);
    if (!b.ok) throw new Error(b.error.message);
    expect([...a.data.entries, ...b.data.entries].map((h) => h.id).sort()).toEqual([baseHold.id, tableHold.id].sort());
    expect(b.data.next).toBeNull();
  });

  retentionTest("hold pages follow creation time and UUID ties without losing Postgres microseconds", async () => {
    const id = await fixture();
    const ids = ["f0000000-0000-4000-8000-000000000001", "e0000000-0000-4000-8000-000000000002", "d0000000-0000-4000-8000-000000000003"];
    for (const [index, holdId] of ids.entries()) {
      expect((await createHold(id, { ...holdInput(), id: holdId }, caller)).ok).toBe(true);
      const stamp = index === 0 ? "2026-01-01T00:00:00.000001Z" : "2026-01-01T00:00:00.000002Z";
      await sql`UPDATE grids.preservation_holds SET created_at=${stamp}::timestamptz WHERE id=${holdId}::uuid`;
    }
    const first = await listHolds(id, { limit: 1 }, caller);
    if (!first.ok || !first.data.next) throw new Error("Missing chronological hold cursor");
    expect(first.data.entries.map((hold) => hold.id)).toEqual([ids[0]!]);
    const second = await listHolds(id, { limit: 1, after: first.data.next }, caller);
    if (!second.ok || !second.data.next) throw new Error("Missing tied hold cursor");
    expect(second.data.entries.map((hold) => hold.id)).toEqual([ids[2]!]);
    expect((await releaseHold(id, ids[2]!, { reason: "Release the cursor row" }, caller)).ok).toBe(true);
    const third = await listHolds(id, { limit: 1, after: second.data.next }, caller);
    expect(third).toMatchObject({ ok: true, data: { entries: [{ id: ids[1]! }], next: null } });
    const all = await listHolds(id, { status: "all" }, caller);
    expect(all.ok && all.data.entries.map((hold) => hold.id)).toEqual([ids[0]!, ids[2]!, ids[1]!]);
    const indexes = await sql<{ indexname: string; indexdef: string }[]>`SELECT indexname,indexdef FROM pg_indexes
      WHERE schemaname='grids' AND tablename='preservation_holds' AND indexname<>'preservation_holds_pkey' ORDER BY indexname`;
    expect(indexes.map((index) => index.indexname)).toEqual(["holds_active_created", "holds_active_scope", "holds_created"]);
    expect(
      indexes
        .filter((index) => index.indexname !== "holds_active_scope")
        .every((index) => index.indexdef.includes("(base_id, created_at, id)")),
    ).toBe(true);
    expect(indexes[1]?.indexdef).toContain("(base_id, table_id)");
    expect(indexes[1]?.indexdef).toContain("WHERE (released_at IS NULL)");
    expect(indexes[0]?.indexdef).toContain("WHERE (released_at IS NULL)");
  });

  retentionTest("concurrent policy updates serialize and exactly one expected revision wins", async () => {
    const id = await fixture();
    const results = await Promise.all([10, 20].map((minimumDays) => setPolicy(id, "entry", { revision: 0, minimumDays }, caller)));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok && r.error.status === 409)).toHaveLength(1);
    expect(await getPolicy(id, "entry", caller)).toMatchObject({ ok: true, data: { revision: 1 } });
  });

  retentionTest("a policy waiting for the base lock rechecks the table incarnation after a schema replacement", async () => {
    const id = await fixture();
    const tableId = identity(id, "entry");
    const opened = await openBase(id, caller, "admin");
    if (!opened.ok) throw new Error(opened.error.message);
    const engine = opened.data;
    const holder = await sql.reserve();
    let waiting: ReturnType<typeof setRetentionPolicy> | undefined;
    let held = false;
    try {
      await holder`BEGIN`;
      held = true;
      const [backend] = await holder<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      if (!backend) throw new Error("Missing lock holder");
      await holder`SELECT id FROM grids.bases WHERE id=${id}::uuid FOR UPDATE`;
      waiting = setRetentionPolicy(id, "entry", { tableId, revision: 0, minimumDays: 30 }, caller);
      const deadline = AbortSignal.timeout(20_000);
      while (true) {
        deadline.throwIfAborted();
        await holder`SELECT pg_stat_clear_snapshot()`;
        const [state] = await holder<{ blocked: boolean }[]>`SELECT EXISTS (SELECT 1 FROM pg_stat_activity
          WHERE ${backend.pid}=ANY(pg_blocking_pids(pid)) AND query LIKE 'SELECT id FROM grids.bases%') AS blocked`;
        if (state?.blocked) break;
        await Bun.sleep(10);
      }
      const original = engine.schema.tables;
      await applySchema(
        engine,
        { id: `account:${anna.id}` },
        { ...engine.schema, tables: original.filter((t) => t.name !== "entry") },
        { expectVersion: 2, backupName: "retention-race-removed" },
      );
      await applySchema(
        engine,
        { id: `account:${anna.id}` },
        { ...engine.schema, tables: original },
        { expectVersion: 3, backupName: "retention-race-added" },
      );
      await holder`COMMIT`;
      held = false;
      expect(await waiting).toMatchObject({ ok: false, error: { status: 409 } });
      expect(await getRetentionPolicy(id, tableId, caller)).toMatchObject({ ok: true, data: null });
      expect(await listRetentionPolicies(id, {}, caller)).toMatchObject({ ok: true, data: { entries: [] } });
    } finally {
      if (held) await holder`ROLLBACK`;
      holder.release();
      await waiting?.catch(() => undefined);
    }
  });

  retentionTest("a manager whose grant changes while waiting for the base lock cannot write", async () => {
    const id = await fixture();
    expect((await grantBaseAccess({ baseId: id, principal: { type: "user", userId: ben.id }, permission: "admin", caller })).ok).toBe(true);
    const holder = await sql.reserve();
    let waiting: ReturnType<typeof setPolicy> | undefined;
    let held = false;
    try {
      await holder`BEGIN`;
      held = true;
      const [backend] = await holder<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      if (!backend) throw new Error("Missing lock holder");
      await holder`SELECT id FROM grids.bases WHERE id=${id}::uuid FOR UPDATE`;
      waiting = setPolicy(id, "entry", { revision: 0, minimumDays: 30 }, callerOf(ben));
      const deadline = AbortSignal.timeout(20_000);
      while (true) {
        deadline.throwIfAborted();
        const [state] = await sql<{ blocked: boolean }[]>`SELECT EXISTS(SELECT 1 FROM pg_stat_activity
          WHERE ${backend.pid}=ANY(pg_blocking_pids(pid)) AND query LIKE 'SELECT id FROM grids.bases%') AS blocked`;
        if (state?.blocked) break;
        await Bun.sleep(10);
      }
      // Simulate the access change that already owns this base lock, then let the queued writer recheck it.
      await holder`UPDATE auth.access SET permission='read' WHERE user_id=${ben.id}::uuid
        AND id IN (SELECT access_id FROM grids.base_access WHERE base_id=${id}::uuid)`;
      await holder`COMMIT`;
      held = false;
      expect(await waiting).toMatchObject({ ok: false, error: { status: 403 } });
      expect(await getPolicy(id, "entry", caller)).toMatchObject({ ok: true, data: null });
    } finally {
      if (held) await holder`ROLLBACK`;
      holder.release();
      await waiting?.catch(() => undefined);
    }
  });

  retentionTest("an outbox failure rolls back the policy, hold, and their audit records together", async () => {
    const id = await fixture();
    await sql`ALTER TABLE events.outbox ADD CONSTRAINT retention_outbox_failure CHECK (kind<>'live') NOT VALID`.simple();
    try {
      await expect(setPolicy(id, "entry", { revision: 0, minimumDays: 30 }, caller)).rejects.toThrow();
      await expect(createHold(id, holdInput(), caller)).rejects.toThrow();
    } finally {
      await sql`ALTER TABLE events.outbox DROP CONSTRAINT retention_outbox_failure`.simple();
    }
    expect(await getPolicy(id, "entry", caller)).toMatchObject({ ok: true, data: null });
    expect(await listHolds(id, { status: "all" }, caller)).toMatchObject({ ok: true, data: { entries: [] } });
    const [events] = await sql<
      { n: number }[]
    >`SELECT count(*)::int AS n FROM audit.events WHERE target_id=${id} AND action LIKE 'grids.retention.%'`;
    expect(events?.n).toBe(0);
  });

  retentionTest("delegated grants authorize their subject while hold stamps and audit name the service actor", async () => {
    const id = await fixture(),
      accountId = testUuid();
    await sql`INSERT INTO auth.service_accounts(id,name,kind,delegated_user_id) VALUES(${accountId}::uuid,'Retention delegate','user_delegated',${ben.id}::uuid)`;
    const account = ServiceAccountSchema.parse({
      id: accountId,
      name: "Retention delegate",
      kind: "user_delegated",
      status: "active",
      delegatedUserId: ben.id,
      appId: null,
      resourceType: null,
      resourceId: null,
      createdBy: null,
      createdAt: "2026-12-03T12:00:00Z",
    });
    const delegated: BaseCaller = testCaller({
      actor: { kind: "service_account", serviceAccount: account, delegatedUser: ben, scopes: ["grids:admin"] },
      accessSubject: callerOf(ben).accessSubject,
    });
    expect(await createHold(id, holdInput(), delegated)).toMatchObject({ ok: false, error: { status: 404 } });
    expect((await grantBaseAccess({ baseId: id, principal: { type: "user", userId: ben.id }, permission: "admin", caller })).ok).toBe(true);
    const writer = testCaller({
      actor: { kind: "service_account", serviceAccount: account, delegatedUser: ben, scopes: ["grids:write"] },
      accessSubject: delegated.accessSubject,
    });
    expect(await createHold(id, holdInput(), writer)).toMatchObject({ ok: false, error: { status: 403 } });
    const held = await createHold(id, holdInput(), delegated);
    expect(held).toMatchObject({ ok: true, data: { createdBy: `service_account:${accountId}` } });
    const [event] = await sql<
      { actor_uid: string; actor_user_id: string; metadata: Record<string, unknown> }[]
    >`SELECT actor_uid,actor_user_id,metadata FROM audit.events WHERE target_id=${id} AND action='grids.retention.hold.create'`;
    expect(event).toMatchObject({
      actor_uid: `service_account:${accountId}`,
      actor_user_id: ben.id,
      metadata: { actorId: `service_account:${accountId}`, serviceAccountId: accountId },
    });
  });

  retentionTest("credential scopes and resource binding cap even an administrator's base grant", async () => {
    const id = await fixture(),
      accountId = testUuid();
    await sql`INSERT INTO auth.service_accounts(id,name,kind) VALUES(${accountId}::uuid,'Scoped retention fixture','standalone')`;
    const account = ServiceAccountSchema.parse({
      id: accountId,
      name: "Scoped retention fixture",
      kind: "standalone",
      status: "active",
      delegatedUserId: null,
      appId: null,
      resourceType: null,
      resourceId: null,
      createdBy: null,
      createdAt: "2026-12-03T12:00:00Z",
    });
    expect(
      (
        await grantBaseAccess({
          baseId: id,
          principal: { type: "service_account", serviceAccountId: accountId },
          permission: "admin",
          caller,
        })
      ).ok,
    ).toBe(true);
    const scoped: BaseCaller = testCaller({
      actor: { kind: "service_account", serviceAccount: account, delegatedUser: null, scopes: ["grids:read"] },
      accessSubject: { type: "service_account", serviceAccountId: accountId },
    });
    expect((await listHolds(id, {}, scoped)).ok).toBe(true);
    expect(await createHold(id, holdInput(), scoped)).toMatchObject({ ok: false, error: { status: 403 } });
    const boundAccount = ServiceAccountSchema.parse({
      ...account,
      kind: "resource_bound",
      appId: "grids",
      resourceType: "base",
      resourceId: testUuid(),
    });
    await sql`UPDATE auth.service_accounts SET kind='resource_bound',app_id='grids',resource_type='base',resource_id=${boundAccount.resourceId}
      WHERE id=${accountId}::uuid`;
    const bound: BaseCaller = testCaller({
      ...scoped,
      actor: { kind: "service_account", serviceAccount: boundAccount, delegatedUser: null, scopes: ["grids:admin"] },
    });
    expect(await listHolds(id, {}, bound)).toMatchObject({ ok: false, error: { status: 404 } });
    expect(await createHold(id, holdInput(), bound)).toMatchObject({ ok: false, error: { status: 404 } });
  });

  retentionTest("history survives a physical directory deletion and schema setup is repeatable", async () => {
    const id = await fixture(),
      input = holdInput();
    await createHold(id, input, caller);
    const released = await releaseHold(id, input.id, { reason: "Keep the release history" }, caller);
    const meter = await meterSql();
    try {
      const statements = await meter.during(async () => {
        await defineRetentionSchema(sql);
        await defineRetentionSchema(sql);
      });
      expect(statements.filter((statement) => /^(ALTER TABLE|CREATE (?:UNIQUE )?INDEX) /i.test(statement))).toEqual([]);
    } finally {
      await meter.close();
    }
    await expect(
      sql.begin(async (tx) => {
        await tx`DELETE FROM grids.bases WHERE id=${id}::uuid`;
        const [row] = await tx<
          { reason: string; release_reason: string; created_by: string }[]
        >`SELECT reason,release_reason,created_by FROM grids.preservation_holds WHERE id=${input.id}::uuid`;
        expect(row).toMatchObject({ reason: input.reason, release_reason: "Keep the release history", created_by: `account:${anna.id}` });
        throw new Error("rollback-fixture");
      }),
    ).rejects.toThrow("rollback-fixture");
    expect(await releaseHold(id, input.id, { reason: "Keep the release history" }, caller)).toEqual(released);
  });

  retentionTest("DATA-13: policy and list reads use two statements; the table period snapshot uses three without locks", async () => {
    const id = await fixture();
    await setPolicy(id, "entry", { revision: 0, minimumDays: 30 }, caller);
    await setPolicy(id, "other", { revision: 0, minimumDays: 30 }, caller);
    await createHold(id, holdInput(), caller);
    await createHold(id, holdInput(), caller);
    const first = await listHolds(id, { limit: 1 }, caller);
    if (!first.ok || !first.data.next) throw new Error("Missing metered hold cursor");
    const policy = await listRetentionPolicies(id, { limit: 1 }, caller);
    if (!policy.ok || !policy.data.next) throw new Error("Missing metered policy cursor");
    const meter = await meterSql();
    try {
      for (const read of [
        () => getPolicy(id, "entry", callerOf(anna)),
        () => listRetentionPolicies(id, {}, callerOf(anna)),
        () => listRetentionPolicies(id, { after: policy.data.next ?? undefined }, callerOf(anna)),
        () => listHolds(id, {}, callerOf(anna)),
        () => listHolds(id, { tableId: identity(id, "entry") }, callerOf(anna)),
        () => listHolds(id, { after: first.data.next ?? undefined }, callerOf(anna)),
        () => listHolds(id, { status: "released" }, callerOf(anna)),
      ]) {
        const statements = await meter.during(async () => {
          expect((await read()).ok).toBe(true);
        });
        expect(statements).toHaveLength(2);
      }
      const tableRead = await meter.during(async () => {
        expect((await readTableRetention(id, "entry", callerOf(anna))).ok).toBe(true);
      });
      expect(tableRead).toHaveLength(3);
      expect(tableRead.some((statement) => /FOR UPDATE|BEGIN|COMMIT/i.test(statement))).toBe(false);
    } finally {
      await meter.close();
    }
  });
});
