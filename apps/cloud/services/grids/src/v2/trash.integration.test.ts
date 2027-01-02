import { afterAll, beforeAll, describe, expect, setSystemTime, spyOn } from "bun:test";
import { sql } from "@k2b/cloud";
import { ServiceAccountSchema, type User } from "@k2b/cloud/contracts";
import { createAppEventTestHarness } from "@k2b/cloud/events/testing";
import { audit } from "@k2b/cloud/services";
import { processQuiesce } from "@k2b/cloud/services/runtime-quiesce";
import { invalidateSettingsCache, writeKey } from "@k2b/cloud/services/settings/store";
import { fail, ok, type Result } from "@k2b/stdlib";
import { bindProcessApplicationId, clearProcessApplicationId } from "../../../../../../scripts/fixtures/platform";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import {
  initializeTestPlatform,
  requireInfraUrl,
  testFor,
  testInfra,
  useMigratedDatabase,
} from "../../../../../../scripts/fixtures/test-infra";
import { gridsCapabilities } from "../capabilities";
import { GridsBase, type Row } from "../engine/base";
import { applySchema } from "../engine/schema-change";
import { GridsDbError } from "../engine/store";
import { tableLifetimes } from "../engine/table-lifetimes";
import { testUuid } from "../integration-test-utils";
import { type BaseCaller, basePermissions, grantBaseAccess, requireBase } from "./access";
import { testCaller, testIdentity } from "./access.test-fixture";
import {
  cleanBaseBackups,
  createBase,
  deleteBase,
  getBase,
  getTrashedBase,
  listBases,
  listTrashedBases,
  openBase,
  openEngine,
  PURGE_SWEEP_BASES,
  PURGE_SWEEP_GRACE_MS,
  purgeBase,
  restoreBackup,
  restoreTrashedBase,
  sweepOrphanObjects,
  sweepPendingBasePurges,
  updateBase,
} from "./bases";
import { v2CapabilityQueries } from "./capabilities";
import { deliverChanges } from "./changes";
import { checkHoldAdmission } from "./hold-admission";
import { people } from "./people";
import { PlatformHost } from "./platform-store";
import {
  createRecord,
  deleteRecord,
  getRecord,
  getTrashedRecord,
  listTrashedRecords,
  purgeRecord,
  recordHistory,
  recordPage,
  restoreRecord,
  updateRecord,
} from "./records";
import { addTable, renameTable } from "./tables";
import { installPurgeGuard } from "./trash-contracts";

const trashTest = testFor("database", "valkey", "rsql");
const must = <T>(r: Result<T>): T => {
  if (!r.ok) throw new Error(r.error.message);
  return r.data;
};
const code = (r: Result<unknown>) => (r.ok ? "ok" : r.error.code);
const status = (r: Result<unknown>) => (r.ok ? 200 : r.error.status);
const person = (name: string): BaseCaller => {
  const id = testUuid();
  const user: User = {
    id,
    uid: `trash-${id}`,
    roles: ["user"],
    provider: "local",
    profile: "user",
    givenname: name,
    sn: "Test",
    displayName: `${name} Test`,
    mail: null,
    avatarHash: null,
    accountExpires: null,
    lastLoginLocal: null,
    memberofGroup: [],
    memberofGroupIds: [],
    manages: [],
    managesGroupIds: [],
    ipa: null,
  };
  return testIdentity({ actor: { kind: "user", user }, accessSubject: { type: "user", userId: id } });
};

describe("Grids v2 trash services", () => {
  const manager = person("Mia");
  const reader = person("Ben");
  const outsider = person("Lia");
  const created: string[] = [];
  const host = new PlatformHost(async () => 64 * 1024 * 1024);
  let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;
  beforeAll(async () => {
    if (!testInfra.database || !testInfra.rsql) return;
    setSystemTime(new Date("2026-12-03T12:00:00Z"));
    database = await useMigratedDatabase("grids_v2_trash");
    await initializeTestPlatform("grids");
    installPurgeGuard();
    clearProcessApplicationId();
    bindProcessApplicationId("grids");
    createAppEventTestHarness("grids", gridsCapabilities);
    const url = new URL(requireInfraUrl("rsql"));
    await writeKey("rsql.url", url.toString().replace(/\/+$/, ""));
    await writeKey("rsql.api_token", process.env.RSQL_API_TOKEN ?? "cloud-code-test-token");
    await writeKey("rsql.allowed_targets", [url.hostname]);
    await invalidateSettingsCache(["rsql.url", "rsql.api_token", "rsql.allowed_targets"]);
    for (const caller of [manager, reader, outsider]) {
      if (caller.actor.kind !== "user") throw new Error("fixture");
      const { user } = caller.actor;
      await sql`INSERT INTO auth.users (id,uid,provider,profile,display_name,given_name,sn) VALUES (${user.id}::uuid,${user.uid},'local','user',${user.displayName},${user.givenname},${user.sn})`;
    }
    await sql`CREATE TABLE grids.test_trash_holds (base_id uuid PRIMARY KEY, held boolean NOT NULL)`;
  }, 120_000);
  afterAll(async () => {
    if (!testInfra.database || !testInfra.rsql) return;
    for (const id of created) await host.remove(id);
    clearProcessApplicationId();
    await database?.drop();
    setSystemTime();
  }, 120_000);

  const fresh = async () => {
    const made = must(await createBase({ name: "Trash contract" }, manager));
    created.push(made.id);
    const engine = must(await openEngine(made.id));
    await applySchema(
      engine,
      { id: "account:fixture" },
      {
        version: 1,
        tables: [
          {
            name: "entries",
            label: "Entries",
            fields: [
              { name: "number", type: "sequence", prefix: "N-", width: 4 },
              { name: "title", type: "text", required: true },
            ],
            rules: { finalise: { sequenceField: "number" }, search: ["title"] },
          },
        ],
      },
      { expectVersion: 1, backupName: "trash_fixture" },
    );
    if (reader.accessSubject.type !== "user") throw new Error("fixture");
    must(
      await grantBaseAccess({
        baseId: made.id,
        principal: { type: "user", userId: reader.accessSubject.userId },
        permission: "read",
        caller: manager,
      }),
    );
    return { id: made.id, engine };
  };

  trashTest("large draft values remain readable in trash and through the restore service", async () => {
    const { id, engine } = await fresh();
    await applySchema(
      engine,
      { id: "account:fixture" },
      {
        ...engine.schema,
        tables: engine.schema.tables.map((t) => ({
          ...t,
          fields: [...t.fields, ...["a", "b", "c"].map((name) => ({ name, type: "longtext" as const }))],
        })),
      },
      { expectVersion: engine.schema.version, backupName: "large_trash" },
    );
    const values = { title: "Large draft", a: "a".repeat(215 * 1024), b: "b".repeat(215 * 1024), c: "c".repeat(215 * 1024) };
    const row = must(await createRecord(id, "entries", values, manager)).record;
    const record = String(row.id);
    must(await deleteRecord(id, "entries", record, { revision: 0 }, manager));
    expect(must(await getTrashedRecord(id, "entries", record, reader)).record).toMatchObject(values);
    expect(must(await listTrashedRecords(id, "entries", {}, reader)).entries[0]?.record).toMatchObject(values);
    expect(must(await restoreRecord(id, "entries", record, { revision: 1 }, manager)).record).toMatchObject(values);
  });

  trashTest("draft trash is permission-aware, actor-stamped, revisioned and pinned to the existing read/write budgets", async () => {
    const { id } = await fresh();
    const original = must(await createRecord(id, "entries", { title: "Needle" }, manager)).record;
    const record = String(original.id);
    if (manager.actor.kind !== "user") throw new Error("fixture");
    const writerId = testUuid();
    await sql`INSERT INTO auth.service_accounts(id,name,kind,delegated_user_id)
      VALUES(${writerId}::uuid,'Draft writer','user_delegated',${manager.actor.user.id}::uuid)`;
    const delegated: BaseCaller = testIdentity({
      accessSubject: manager.accessSubject,
      actor: {
        kind: "service_account",
        serviceAccount: ServiceAccountSchema.parse({
          id: writerId,
          name: "Draft writer",
          owner: { kind: "person", userId: manager.actor.user.id },
          access: "owner",
          managedBy: null,
          status: "active",
          appId: null,
          resourceType: null,
          resourceId: null,
          createdBy: null,
          createdAt: "2026-12-03T12:00:00Z",
        }),
        delegatedUser: manager.actor.user,
        scopes: ["grids:write"],
      },
    });
    expect(status(await deleteRecord(id, "entries", record, { revision: 0 }, reader))).toBe(403);
    expect(status(await getTrashedRecord(id, "entries", record, outsider))).toBe(404);
    expect(status(await recordHistory(id, "entries", record, { order: "newest", after: 1 }, outsider))).toBe(404);
    expect(status(await listTrashedRecords(id, "entries", { after: "invalid" }, outsider))).toBe(404);
    expect(status(await addTable(id, { version: 2, name: " " }, outsider))).toBe(404);
    expect(status(await renameTable(id, "entries", { version: 2, name: " " }, reader))).toBe(403);
    const meter = await meterSql();
    try {
      expect(
        (
          await meter.during(async () => {
            must(await deleteRecord(id, "entries", record, { revision: 0 }, delegated));
          })
        ).length,
      ).toBe(1);
      expect(status(await getRecord(id, "entries", record, manager))).toBe(404);
      expect(must(await recordPage(id, "entries", {}, manager)).total).toBe(0);
      const saved = must(await getTrashedRecord(id, "entries", record, reader));
      expect(saved.record.revision).toBe(1);
      expect(saved.deletion.deletedBy).toBe(
        `service_account:${delegated.actor.kind === "service_account" ? delegated.actor.serviceAccount.id : ""}`,
      );
      expect(
        (
          await meter.during(async () => {
            must(await getTrashedRecord(id, "entries", record, testCaller(reader)));
          })
        ).length,
      ).toBe(2);
      expect(
        (
          await meter.during(async () => {
            must(await listTrashedRecords(id, "entries", {}, testCaller(reader)));
          })
        ).length,
      ).toBe(2);
      expect(status(await restoreRecord(id, "entries", record, { revision: 1 }, reader))).toBe(403);
      expect(code(await restoreRecord(id, "entries", record, { revision: 0 }, manager))).toBe("RECORD_CHANGED");
      expect(
        (
          await meter.during(async () => {
            must(await restoreRecord(id, "entries", record, { revision: 1 }, manager));
          })
        ).length,
      ).toBe(5);
    } finally {
      await meter.close();
    }
    expect(must(await getRecord(id, "entries", record, manager)).record).toMatchObject({
      id: original.id,
      revision: 2,
      created_at: original.created_at,
    });
    expect(must(await recordHistory(id, "entries", record, {}, reader)).entries.map((entry) => entry.action)).toEqual([
      undefined,
      "trash",
      "restore",
    ]);
    must(await deleteRecord(id, "entries", record, { revision: 2 }, manager));
    const again = must(await getTrashedRecord(id, "entries", record, manager));
    expect(again.record.revision).toBe(3);
    expect(status(await purgeRecord(id, "entries", record, { revision: 3 }, reader))).toBe(403);
    expect(code(await purgeRecord(id, "entries", record, { revision: 3 }, manager))).toBe("PURGE_GUARD_UNAVAILABLE");
    for (const refusal of ["PURGE_HELD", "RETENTION_ACTIVE"] as const) {
      installPurgeGuard(async () => fail({ code: refusal, status: 409, message: "Held or retained." }));
      expect(code(await purgeRecord(id, "entries", record, { revision: 3 }, manager))).toBe(refusal);
    }
    installPurgeGuard(async () => {
      throw new Error("offline");
    });
    expect(code(await purgeRecord(id, "entries", record, { revision: 3 }, manager))).toBe("PURGE_GUARD_UNAVAILABLE");
    installPurgeGuard(async (target) => {
      expect(target.kind).toBe("record");
      if (target.kind !== "record") throw new Error("Expected a record");
      expect(target.deletion).toEqual(again.deletion);
      expect(target.revision).toBe(3);
      expect(target.table).toBe("entries");
      expect(target.tableId).toMatch(/^[0-9a-f-]{36}$/);
      return ok();
    });
    must(await purgeRecord(id, "entries", record, { revision: 3 }, manager));
    const [purged] = await sql<{ metadata: { table: string; record: string; deletionId: string } }[]>`
      SELECT metadata FROM audit.events WHERE action='grids.record.purge' AND target_id=${id}`;
    expect(purged!.metadata).toMatchObject({ table: "entries", record, deletionId: again.deletion.deletionId });
    expect(status(await getTrashedRecord(id, "entries", record, manager))).toBe(404);
    expect(must(await recordHistory(id, "entries", record, {}, manager)).entries.at(-1)?.action).toBe("purge");
    expect(Number(must(await createRecord(id, "entries", { title: "Next" }, manager)).record.id)).toBeGreaterThan(Number(record));
    await deliverChanges(id);
    const events = await sql<
      { payload: { data: { action?: string } } }[]
    >`SELECT payload FROM events.outbox WHERE app_id='grids' AND payload->'place'->>'id'=${id} AND payload->>'type'='grids.record.deleted' ORDER BY created_at,id`;
    expect(events.map((event) => event.payload.data.action).sort()).toEqual(["purge", "trash", "trash"]);
  });

  trashTest("whole-base trash includes finals, hides normal entry points and protects objects; restore preserves grants", async () => {
    const { id, engine } = await fresh();
    const row = must(await createRecord(id, "entries", { title: "Final" }, manager)).record;
    must(await updateRecord(id, "entries", String(row.id), { revision: 0, values: {}, options: { finalize: true } }, manager));
    expect(code(await deleteRecord(id, "entries", String(row.id), { revision: 1 }, manager))).toBe("FINAL_RECORD");
    const before = await host.copies(id);
    must(await deleteBase(id, manager));
    const deleted = must(await getTrashedBase(id, reader));
    expect(await requireBase(id, testCaller(manager), "read")).toBeNull();
    expect(await basePermissions(id, [manager, reader])).toEqual(["none", "none"]);
    for (const answer of [
      await getBase(id, manager),
      await openBase(id, testCaller(manager), "read"),
      await updateBase(id, { name: "Hidden" }, manager),
      await restoreBackup(id, { version: 2, before: 2 }, manager),
    ])
      expect(status(answer)).toBe(404);
    expect(must(await listBases(manager)).some((base) => base.id === id)).toBe(false);
    expect(must(await listTrashedBases(reader)).entries.some((entry) => entry.base.id === id)).toBe(true);
    expect(status(await getTrashedBase(id, outsider))).toBe(404);
    await expect(engine.insert({ id: "account:fixture" }, "entries", { title: "Late" })).rejects.toMatchObject({ code: "trashed" });
    await cleanBaseBackups(id);
    for (let page = 0; page < 16; page++) await sweepOrphanObjects();
    expect(await host.copies(id)).toEqual(before);
    expect(status(await restoreTrashedBase(id, { deletionId: deleted.deletion.deletionId }, reader))).toBe(403);
    must(await restoreTrashedBase(id, { deletionId: deleted.deletion.deletionId }, manager));
    expect(must(await getRecord(id, "entries", String(row.id), reader)).record.state).toBe("final");
    must(await deleteBase(id, manager));
    expect(status(await restoreTrashedBase(id, { deletionId: deleted.deletion.deletionId }, manager))).toBe(409);
  });

  trashTest("a Code owner's title follows rename; only successful physical purge reports its deletion", async () => {
    const { id } = await fresh();
    const title = v2CapabilityQueries["base.read"].codeResourceTitle;
    expect(await title(sql, id)).toBe("Trash contract");
    expect(await title(sql, "not-a-uuid")).toBeNull();
    expect(await title(sql, testUuid())).toBeNull();
    const [account] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts(name,kind,handle,title)
      VALUES(${`code:grids.base:${id}`},'code','code-7k2q9m4xwt','Trash contract') RETURNING id`;
    await sql`INSERT INTO code.codes(id,owner_kind,owner_type,owner_id,title,service_account_id)
      VALUES('c_basetitle','resource','grids.base',${id},'Code',${account!.id}::uuid)`;
    const principal = { type: "service_account" as const, serviceAccountId: account!.id };
    const reports = () => sql`SELECT payload FROM events.outbox
      WHERE app_id='grids' AND kind='code_owner_deleted' AND payload->>'id'=${id}`;
    try {
      const grant = must(await grantBaseAccess({ baseId: id, principal, permission: "write", caller: manager }));
      must(await updateBase(id, { name: "Renamed Code owner" }, manager));
      expect(await title(sql, id)).toBe("Renamed Code owner");
      expect((await sql`SELECT title,handle FROM auth.service_accounts WHERE id=${account!.id}::uuid`)[0]).toEqual({
        title: "Renamed Code owner",
        handle: "code-7k2q9m4xwt",
      });
      expect((await sql`SELECT service_account_id,permission FROM auth.access WHERE id=${grant.id}::uuid`)[0]).toEqual({
        service_account_id: account!.id,
        permission: "write",
      });
      must(await deleteBase(id, manager));
      expect(await title(sql, id)).toBeNull();
      expect(await reports()).toEqual([]);
      let deleted = must(await getTrashedBase(id, manager));
      must(await restoreTrashedBase(id, { deletionId: deleted.deletion.deletionId }, manager));
      expect(await title(sql, id)).toBe("Renamed Code owner");
      expect(await reports()).toEqual([]);
      must(await deleteBase(id, manager));
      deleted = must(await getTrashedBase(id, manager));
      installPurgeGuard(async () => ok());
      const remove = spyOn(PlatformHost.prototype, "remove").mockRejectedValue(new GridsDbError("offline", "unavailable"));
      try {
        expect(status(await purgeBase(id, { deletionId: deleted.deletion.deletionId }, manager))).toBe(503);
        expect(await reports()).toEqual([]);
      } finally {
        remove.mockRestore();
      }
      must(await purgeBase(id, { deletionId: deleted.deletion.deletionId }, manager));
      expect(await reports()).toEqual([{ payload: { type: "grids.base", id } }]);
      expect(await title(sql, id)).toBeNull();
      expect(status(await purgeBase(id, { deletionId: deleted.deletion.deletionId }, manager))).toBe(404);
      expect(await reports()).toHaveLength(1);
    } finally {
      installPurgeGuard();
      // Its account goes with the Code.
      await sql`DELETE FROM code.codes WHERE id='c_basetitle'`;
    }
  });

  trashTest("base purge records a durable intent before storage; failures stay visible and retryable", async () => {
    const { id } = await fresh();
    const active = await purgeBase(id, { deletionId: testUuid() }, manager);
    expect(status(active)).toBe(404);
    must(await deleteBase(id, manager));
    const { deletion } = must(await getTrashedBase(id, manager));
    installPurgeGuard(async () => fail({ code: "PURGE_HELD", status: 409, message: "Hold." }));
    expect(code(await purgeBase(id, { deletionId: deletion.deletionId }, manager))).toBe("PURGE_HELD");
    expect(must(await getTrashedBase(id, manager)).purgeStartedAt).toBeNull();
    installPurgeGuard(async (target) => {
      expect(target.kind).toBe("base");
      if (target.kind !== "base" || target.operation) throw new Error("Expected a base purge");
      expect(target.deletion).toEqual(deletion);
      const { entries } = await target.contents({ limit: 1 });
      expect(entries).toHaveLength(1);
      expect(entries[0]!.complete).toBe(true);
      expect(entries[0]!.createdAt).not.toBeNull();
      const tables = await entries[0]!.tables();
      expect(tables.complete).toBe(true);
      expect(tables.entries[0]!.name).toBe("entries");
      return ok();
    });
    const remove = spyOn(PlatformHost.prototype, "remove").mockImplementation(async () => {
      throw new GridsDbError("storage offline", "unavailable");
    });
    try {
      expect(status(await purgeBase(id, { deletionId: deletion.deletionId }, manager))).toBe(503);
    } finally {
      remove.mockRestore();
    }
    expect(must(await getTrashedBase(id, manager)).purgeStartedAt).not.toBeNull();
    await sql.begin(async (tx) => {
      const [row] = await tx`SELECT purge_started_at FROM grids.bases WHERE id=${id}::uuid FOR UPDATE`;
      // The Hold writer's required gate: it cannot add a Hold after this durable intent.
      expect(row!.purge_started_at).not.toBeNull();
    });
    expect(code(await restoreTrashedBase(id, { deletionId: deletion.deletionId }, manager))).toBe("BASE_PURGING");
    installPurgeGuard(async () => {
      throw new Error("A retry must continue the committed intent.");
    });
    must(await purgeBase(id, { deletionId: deletion.deletionId }, manager));
    expect(status(await getTrashedBase(id, manager))).toBe(404);
    expect(await host.copies(id)).toEqual([]);
    const audit = await sql<
      { action: string }[]
    >`SELECT action FROM audit.events WHERE target_id=${id} AND action LIKE 'grids.base.purge%' ORDER BY action`;
    expect(audit.map((entry) => entry.action)).toEqual(["grids.base.purge", "grids.base.purge_started"]);
  });

  trashTest("maintenance resumes an interrupted purge after grace and completes owner and grant cleanup once", async () => {
    const { id } = await fresh();
    const [account] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts(name,kind,handle,title)
      VALUES(${`code:grids.base:${id}`},'code','code-8k2q9m4xwt','Purge recovery fixture') RETURNING id`;
    try {
      must(
        await grantBaseAccess({
          baseId: id,
          principal: { type: "service_account", serviceAccountId: account!.id },
          permission: "write",
          caller: manager,
        }),
      );
      const grants = await sql<{ access_id: string }[]>`SELECT access_id FROM grids.base_access WHERE base_id=${id}::uuid`;
      must(await deleteBase(id, manager));
      const { deletion } = must(await getTrashedBase(id, manager));
      installPurgeGuard(async () => ok());
      const page = spyOn(PlatformHost.prototype, "purgePage").mockImplementation(async () => {
        // Simulate process interruption after one external delete, before directory completion.
        const [copy] = await host.copies(id);
        if (copy) await host.remove(copy, { backup: false });
        throw new GridsDbError("interrupted", "unavailable");
      });
      try {
        expect(status(await purgeBase(id, { deletionId: deletion.deletionId }, manager))).toBe(503);
      } finally {
        page.mockRestore();
      }
      installPurgeGuard(async () => {
        throw new Error("A committed intent must not be reauthorized");
      });
      await sweepPendingBasePurges();
      expect(status(await getTrashedBase(id, manager))).toBe(200);
      await sql`UPDATE grids.bases SET purge_started_at=now() - ${PURGE_SWEEP_GRACE_MS + 1} * interval '1 millisecond' WHERE id=${id}::uuid`;
      await Promise.all([sweepPendingBasePurges(), sweepPendingBasePurges()]);
      await sweepPendingBasePurges();
      expect(status(await getTrashedBase(id, manager))).toBe(404);
      expect(await host.copies(id)).toEqual([]);
      expect(await sql`SELECT id FROM auth.access WHERE id IN ${sql(grants.map((grant) => grant.access_id))}`).toHaveLength(0);
      expect(await sql`SELECT id FROM events.outbox WHERE kind='code_owner_deleted' AND payload->>'id'=${id}`).toHaveLength(1);
      expect(await sql`SELECT id FROM audit.events WHERE target_id=${id} AND action='grids.base.purge'`).toHaveLength(1);
      expect(
        (await sql`SELECT actor_user_id FROM audit.events WHERE target_id=${id} AND action='grids.base.purge'`)[0]!.actor_user_id,
      ).toBe(manager.accessSubject.type === "user" ? manager.accessSubject.userId : null);
    } finally {
      await sql`DELETE FROM auth.service_accounts WHERE id=${account!.id}::uuid`;
      installPurgeGuard();
    }
  });

  const pendingPurges = async (count: number) => {
    const ids: string[] = [];
    for (let i = 0; i < count; i++) {
      const id = testUuid();
      ids.push(id);
      await sql`INSERT INTO grids.bases(id,name,deleted_at,deletion_id,deleted_by,purge_started_at,purge_started_by)
        VALUES(${id}::uuid,'Recovery budget',now(),${testUuid()}::uuid,'fixture',now() - interval '1 hour','fixture')`;
    }
    return ids;
  };

  trashTest("purge maintenance bounds each pass, skips locked bases and persists failure backoff", async () => {
    const ids = await pendingPurges(PURGE_SWEEP_BASES + 1);
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const skipped = Promise.withResolvers<void>();
    const page = spyOn(PlatformHost.prototype, "purgePage").mockImplementation(async () => {
      entered.resolve();
      await release.promise;
      throw new GridsDbError("offline", "unavailable");
    });
    const first = sweepPendingBasePurges();
    try {
      await entered.promise;
      const second = sweepPendingBasePurges({
        skipped: (id) => {
          if (id === ids[0]) skipped.resolve();
        },
      });
      await skipped.promise;
      release.resolve();
      await Promise.all([first, second]);
      // No overlap can claim a row while the other transaction holds it; failed rows are deferred durably.
      const rows = await sql<
        { id: string; purge_failures: number; deferred: boolean }[]
      >`SELECT id,purge_failures,purge_retry_at > now() AS deferred
        FROM grids.bases WHERE id IN ${sql(ids)}`;
      expect(rows.filter((row) => row.purge_failures > 0)).toHaveLength(PURGE_SWEEP_BASES);
      expect(rows.find((row) => row.id === ids.at(-1))).toMatchObject({ purge_failures: 0, deferred: null });
      expect(rows.filter((row) => row.purge_failures > 0).every((row) => row.purge_failures === 1 && row.deferred)).toBe(true);
      const failed = rows.find((row) => row.purge_failures === 1)!;
      await sql`UPDATE grids.bases SET purge_retry_at=now() - interval '1 second' WHERE id=${failed.id}::uuid`;
      await sweepPendingBasePurges();
      expect((await sql`SELECT purge_failures FROM grids.bases WHERE id=${failed.id}::uuid`)[0]!.purge_failures).toBe(2);
    } finally {
      release.resolve();
      await first;
      page.mockRestore();
      await sql`DELETE FROM grids.bases WHERE id IN ${sql(ids)}`;
    }
  });

  trashTest("maintenance pause during a purge page leaves every later base untouched", async () => {
    const ids = await pendingPurges(3);
    const page = spyOn(PlatformHost.prototype, "purgePage").mockImplementation(async () => {
      await processQuiesce.quiesce();
      throw new GridsDbError("offline", "unavailable");
    });
    try {
      await sweepPendingBasePurges();
      expect(page).toHaveBeenCalledTimes(1);
      const rows = await sql<
        { id: string; purge_failures: number; purge_retry_at: Date | null }[]
      >`SELECT id,purge_failures,purge_retry_at FROM grids.bases WHERE id IN ${sql(ids)} ORDER BY purge_started_at,id`;
      expect(rows[0]!.purge_failures).toBe(1);
      expect(rows.slice(1).map((row) => [row.purge_failures, row.purge_retry_at])).toEqual([
        [0, null],
        [0, null],
      ]);
    } finally {
      await processQuiesce.resume();
      page.mockRestore();
      await sql`DELETE FROM grids.bases WHERE id IN ${sql(ids)}`;
    }
  });

  trashTest("a failed retry-state write is visible and does not strand later bases in the pass", async () => {
    const ids = await pendingPurges(3);
    await sql`UPDATE grids.bases SET name='Retry write failure' WHERE id=${ids[0]}::uuid`;
    await sql`CREATE FUNCTION grids.test_purge_retry_failure() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.name = 'Retry write failure' THEN RAISE EXCEPTION 'retry state unavailable'; END IF;
        RETURN NEW;
      END $$`.simple();
    await sql`CREATE TRIGGER test_purge_retry_failure BEFORE UPDATE ON grids.bases
      FOR EACH ROW EXECUTE FUNCTION grids.test_purge_retry_failure()`.simple();
    const page = spyOn(PlatformHost.prototype, "purgePage").mockRejectedValue(new GridsDbError("storage offline", "unavailable"));
    const warning = spyOn(console, "warn").mockImplementation(() => {});
    try {
      await sweepPendingBasePurges();
      expect(page).toHaveBeenCalledTimes(3);
      const rows = await sql<
        { id: string; purge_failures: number }[]
      >`SELECT id,purge_failures FROM grids.bases WHERE id IN ${sql(ids)} ORDER BY purge_started_at,id`;
      expect(rows.map((row) => row.purge_failures)).toEqual([0, 1, 1]);
      expect(warning.mock.calls).toContainEqual([
        "[grids:v2-purge-sweep]",
        "Interrupted base purge could not save retry state; the next pass retries",
        expect.objectContaining({
          baseId: ids[0],
          name: expect.any(String),
          error: expect.objectContaining({ code: "P0001", message: "raise_exception" }),
        }),
      ]);
      expect(warning.mock.calls).toContainEqual([
        "[grids:v2-purge-sweep]",
        "Interrupted base purge failed; retry scheduled",
        expect.objectContaining({ baseId: ids[1], code: "unavailable", name: "Error", error: "storage offline" }),
      ]);
    } finally {
      page.mockRestore();
      warning.mockRestore();
      await sql`DROP TRIGGER test_purge_retry_failure ON grids.bases`.simple();
      await sql`DROP FUNCTION grids.test_purge_retry_failure()`.simple();
      await sql`DELETE FROM grids.bases WHERE id IN ${sql(ids)}`;
    }
  });

  trashTest("content inventory pages preserve removed incarnations and expose unknown backup provenance", async () => {
    const { id, engine } = await fresh();
    const first = (await tableLifetimes(engine.store)).entries[0]!;
    await applySchema(
      engine,
      { id: "account:fixture" },
      { ...engine.schema, tables: [] },
      {
        expectVersion: engine.schema.version,
        backupName: "catalog_before",
      },
    );
    const legacy = await engine.store.duplicate("catalog_legacy");
    await legacy.transaction([{ sql: "DROP TRIGGER grids_table_lifetimes_schema" }, { sql: "DROP TABLE grids_table_lifetimes" }]);
    const found = [];
    for (let cursor: string | null | undefined; cursor !== null; ) {
      const page = await host.contents(id, "2026-12-03T12:00:00.000Z", { after: cursor, limit: 1 });
      found.push(...page.entries);
      cursor = page.next;
    }
    expect(found).toHaveLength(3);
    const old = found.find((entry) => entry.object === legacy.name)!;
    expect(old.complete).toBe(false);
    expect(await old.tables()).toEqual({ complete: false, entries: [], next: null });
    for (const entry of found.filter((entry) => entry !== old)) {
      expect(entry.complete).toBe(true);
      expect(entry.createdAt).not.toBeNull();
      expect((await entry.tables()).entries.map((table) => table.id)).toContain(first.id);
    }
  });

  trashTest("backup restore and cleanup consult Holds under the directory lock", async () => {
    const { id, engine } = await fresh();
    await applySchema(
      engine,
      { id: "account:fixture" },
      { ...engine.schema, tables: [] },
      {
        expectVersion: engine.schema.version,
        backupName: "held_backup",
      },
    );
    await engine.store.duplicate("unreferenced");
    await engine.store.duplicate("also-unreferenced");
    const before = await host.copies(id);
    const operations: string[] = [];
    const signals: AbortSignal[] = [];
    const open = PlatformHost.prototype.open;
    const observe = spyOn(PlatformHost.prototype, "open").mockImplementation(function (this: PlatformHost, object, signal) {
      if (object.startsWith(id) && signal) signals.push(signal);
      return open.call(this, object, signal);
    });
    installPurgeGuard(async (target) => {
      if (target.kind !== "base" || !target.operation) throw new Error("Expected a backup operation");
      operations.push(target.operation);
      const start = signals.length;
      const page = await target.contents({ limit: 1 });
      expect(page.entries).toHaveLength(1);
      expect(page.entries[0]!.complete).toBe(true);
      expect((await page.entries[0]!.tables()).complete).toBe(true);
      const next = await target.contents({ after: page.next!, limit: 1 });
      expect(next.entries).toHaveLength(1);
      expect(signals.length - start).toBeGreaterThanOrEqual(2);
      expect(new Set(signals.slice(start)).size).toBe(1);
      return fail({ code: "PURGE_HELD", status: 409, message: "A hold prevents restoring this backup." });
    });
    try {
      const result = await restoreBackup(id, { version: engine.schema.version, before: engine.schema.version }, manager);
      expect(code(result)).toBe("PURGE_HELD");
      expect(!result.ok && result.error.message).toContain("hold");
      await cleanBaseBackups(id);
      expect(await host.copies(id)).toEqual(before);
      expect(operations).toEqual(["backup_restore", "backup_cleanup"]);
    } finally {
      observe.mockRestore();
      installPurgeGuard();
    }
    await cleanBaseBackups(id);
    expect(await host.copies(id)).toEqual(before);
    expect(code(await restoreBackup(id, { version: engine.schema.version, before: engine.schema.version }, manager))).toBe(
      "PURGE_GUARD_UNAVAILABLE",
    );
    installPurgeGuard(async () => ok());
    await cleanBaseBackups(id);
    expect(await host.copies(id)).toEqual([`${id}:backup:held_backup`]);
    expect(must(await restoreBackup(id, { version: engine.schema.version, before: engine.schema.version }, manager))).toEqual({
      schemaVersion: engine.schema.version + 1,
    });
  });

  trashTest("snapshot stamps bind to destination objects and failed stamping leaves their age unknown", async () => {
    const { id, engine } = await fresh();
    await applySchema(
      engine,
      { id: "account:fixture" },
      { ...engine.schema, tables: [] },
      {
        expectVersion: engine.schema.version,
        backupName: "stamp_source",
      },
    );
    const source = `${id}:backup:stamp_source`;
    const copy = `${id}:g1.snapshot_copy`;
    const imported = `${id}:g0.snapshot_import`;
    const file = await (await host.open(source)).exportFile();
    await host.nextGeneration(id, copy);
    await host.importFile(imported, file);
    for (const object of [source, copy, imported]) {
      const [stamp] = await (await host.open(object)).query(`SELECT
        (SELECT value FROM grids_meta WHERE key = 'snapshot_at') AS at,
        (SELECT value FROM grids_meta WHERE key = 'snapshot_of') AS object`);
      expect(stamp).toEqual({ at: "2026-12-03T12:00:00.000Z", object });
    }
    const failedCopy = `${id}:g2.failed_stamp`;
    const failedImport = `${id}:g0.failed_stamp`;
    const open = host.open.bind(host);
    const stamping = spyOn(host, "open").mockImplementation(async (object, signal) => {
      const store = await open(object, signal);
      if (object === failedCopy || object === failedImport) {
        const transaction = store.transaction.bind(store);
        store.transaction = (statements) =>
          statements.some((statement) => statement.sql.includes("'snapshot_at'"))
            ? Promise.reject(new Error("snapshot stamp unavailable"))
            : transaction(statements);
      }
      return store;
    });
    try {
      await expect(host.nextGeneration(id, failedCopy)).rejects.toThrow("snapshot stamp unavailable");
      await expect(host.importFile(failedImport, file)).rejects.toThrow("snapshot stamp unavailable");
    } finally {
      stamping.mockRestore();
    }
    const inventory = await host.contents(id, "2026-12-03T12:00:00.000Z");
    for (const object of [source, copy, imported])
      expect(inventory.entries.find((entry) => entry.object === object)?.createdAt).toBe("2026-12-03T12:00:00.000Z");
    for (const object of [failedCopy, failedImport])
      expect(inventory.entries.find((entry) => entry.object === object)?.createdAt).toBeNull();
    const deadline = new AbortController();
    const first = await host.contents(id, "2026-12-03T12:00:00.000Z", { limit: 1 }, deadline.signal);
    deadline.abort();
    await expect(first.entries[0]!.tables()).rejects.toThrow();
    await expect(host.contents(id, "2026-12-03T12:00:00.000Z", { after: first.next!, limit: 1 }, deadline.signal)).rejects.toThrow();
  });

  trashTest("restore uses the locked directory object with five statements even when the cached generation disappeared", async () => {
    const { id, engine } = await fresh();
    const row = must(await createRecord(id, "entries", { title: "New generation" }, manager)).record;
    const record = String(row.id);
    const purged = must(await createRecord(id, "entries", { title: "Purge in new generation" }, manager)).record;
    must(await deleteRecord(id, "entries", record, { revision: 0 }, manager));
    must(await deleteRecord(id, "entries", String(purged.id), { revision: 0 }, manager));
    const object = `${id}:g1.pool`;
    await host.importFile(object, await engine.store.exportFile());
    await sql`UPDATE grids.bases SET generation=1,object=${object} WHERE id=${id}::uuid`;
    await host.remove(id, { backup: false });
    const meter = await meterSql();
    try {
      const statements = await meter.during(async () => {
        expect(must(await restoreRecord(id, "entries", record, { revision: 1 }, manager)).record.title).toBe("New generation");
      });
      expect(statements).toHaveLength(5);
    } finally {
      await meter.close();
    }
    installPurgeGuard(async () => ok());
    expect(code(await purgeRecord(id, "entries", String(purged.id), { revision: 1 }, manager))).toBe("ok");
    expect(
      await (await host.open(object)).query("SELECT 1 FROM grids_trash WHERE table_name='entries' AND row_id=?", [Number(purged.id)]),
    ).toEqual([]);
    expect(must(await getRecord(id, "entries", record, reader)).record.title).toBe("New generation");
  });

  trashTest("record purge commits intent and audit before storage and retries each crash window once", async () => {
    const { id, engine } = await fresh();
    const row = must(await createRecord(id, "entries", { title: "Retained until audited" }, manager)).record;
    const record = String(row.id);
    must(await deleteRecord(id, "entries", record, { revision: 0 }, manager));
    installPurgeGuard(async () => ok());
    const auditFailure = spyOn(audit, "record").mockRejectedValue(new Error("audit offline"));
    try {
      await expect(purgeRecord(id, "entries", record, { revision: 1 }, manager)).rejects.toThrow("audit offline");
    } finally {
      auditFailure.mockRestore();
    }
    expect(await sql`SELECT 1 FROM grids.record_purges WHERE base_id=${id}::uuid`).toHaveLength(0);
    const original = GridsBase.prototype.purge;
    const storageFailure = spyOn(GridsBase.prototype, "purge").mockImplementation(async () => {
      // A separate PG connection must see the intent and audit before SQLite is touched.
      expect(await sql`SELECT 1 FROM grids.record_purges WHERE base_id=${id}::uuid AND completed_at IS NULL`).toHaveLength(1);
      expect(await sql`SELECT 1 FROM audit.events WHERE action='grids.record.purge' AND target_id=${id}`).toHaveLength(1);
      throw new GridsDbError("storage offline", "unavailable");
    });
    try {
      expect(status(await purgeRecord(id, "entries", record, { revision: 1 }, manager))).toBe(503);
    } finally {
      storageFailure.mockRestore();
    }
    expect(code(await restoreRecord(id, "entries", record, { revision: 1 }, manager))).toBe("RECORD_PURGING");
    const backup = await restoreBackup(id, { version: engine.schema.version, before: engine.schema.version }, manager);
    expect(!backup.ok && backup.error.message).toContain("deletion is in progress");
    expect(must(await getTrashedRecord(id, "entries", record, manager)).record.title).toBe("Retained until audited");
    // A retry cannot use its durable intent to bypass a changed or unavailable guard.
    installPurgeGuard();
    expect(code(await purgeRecord(id, "entries", record, { revision: 1 }, manager))).toBe("PURGE_GUARD_UNAVAILABLE");
    expect(must(await getTrashedRecord(id, "entries", record, manager)).record.title).toBe("Retained until audited");
    installPurgeGuard(async () => ok());
    const afterCommit = spyOn(GridsBase.prototype, "purge").mockImplementation(async function (this: GridsBase, ...args) {
      await original.apply(this, args);
      throw new GridsDbError("lost completion", "unavailable");
    });
    try {
      expect(status(await purgeRecord(id, "entries", record, { revision: 1 }, manager))).toBe(503);
    } finally {
      afterCommit.mockRestore();
    }
    expect(status(await getTrashedRecord(id, "entries", record, manager))).toBe(404);
    // Purge is not historical-image erasure; normal Read access to retained history remains.
    expect(
      must(await recordHistory(id, "entries", record, {}, reader)).entries.some(
        (entry) => entry.before?.title === "Retained until audited",
      ),
    ).toBe(true);
    await applySchema(
      engine,
      { id: "account:fixture" },
      { version: engine.schema.version, tables: [] },
      {
        expectVersion: engine.schema.version,
        backupName: "after_record_purge",
      },
    );
    for (const result of await Promise.all([
      purgeRecord(id, "entries", record, { revision: 1 }, manager),
      purgeRecord(id, "entries", record, { revision: 1 }, manager),
    ]))
      must(result);
    expect(await sql`SELECT 1 FROM audit.events WHERE action='grids.record.purge' AND target_id=${id}`).toHaveLength(1);
    expect(await sql`SELECT 1 FROM grids.record_purges WHERE base_id=${id}::uuid AND completed_at IS NOT NULL`).toHaveLength(1);
  });

  trashTest("a Hold racing an in-flight record purge refuses its pending intent and retries recheck Holds", async () => {
    const { id } = await fresh();
    const row = must(await createRecord(id, "entries", { title: "Preserved history" }, manager)).record;
    const record = String(row.id);
    must(await deleteRecord(id, "entries", record, { revision: 0 }, manager));
    installPurgeGuard(async (target, { tx }) => {
      const [hold] = await tx`SELECT held FROM grids.test_trash_holds WHERE base_id=${target.baseId}::uuid`;
      return hold?.held ? fail({ code: "PURGE_HELD", status: 409, message: "Hold." }) : ok();
    });
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const storage = spyOn(GridsBase.prototype, "purge").mockImplementation(async () => {
      entered.resolve();
      await release.promise;
      throw new GridsDbError("storage offline", "unavailable");
    });
    const purging = purgeRecord(id, "entries", record, { revision: 1 }, manager);
    let holding: Promise<Result<void>> | undefined;
    try {
      await entered.promise;
      holding = sql.begin(async (tx) => {
        await tx`SELECT id FROM grids.bases WHERE id=${id}::uuid FOR UPDATE`;
        const allowed = await checkHoldAdmission(id, tx, "entries");
        if (!allowed.ok) return allowed;
        await tx`INSERT INTO grids.test_trash_holds VALUES (${id}::uuid,true)`;
        return ok();
      });
      let waiting = 0;
      for (let turn = 0; turn < 100 && !waiting; turn++) {
        const [state] = await sql`SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%grids.bases%FOR UPDATE%'`;
        waiting = Number(state!.n);
        if (!waiting) await Bun.sleep(20);
      }
      expect(waiting).toBeGreaterThan(0);
      release.resolve();
      expect(status(await purging)).toBe(503);
      expect(code(await holding)).toBe("PURGE_IN_PROGRESS");
      expect(await sql`SELECT 1 FROM grids.test_trash_holds WHERE base_id=${id}::uuid`).toHaveLength(0);
      await sql.begin(async (tx) => {
        await tx`SELECT id FROM grids.bases WHERE id=${id}::uuid FOR UPDATE`;
        expect(code(await checkHoldAdmission(id, tx))).toBe("PURGE_IN_PROGRESS");
        expect(code(await checkHoldAdmission(id, tx, "unrelated"))).toBe("ok");
      });
    } finally {
      release.resolve();
      await purging;
      await holding;
      storage.mockRestore();
    }
    // A Hold from an older writer must also fence a previously accepted intent.
    await sql`INSERT INTO grids.test_trash_holds VALUES (${id}::uuid,true)`;
    const noRemoval = spyOn(GridsBase.prototype, "purge");
    try {
      expect(code(await purgeRecord(id, "entries", record, { revision: 1 }, manager))).toBe("PURGE_HELD");
      expect(noRemoval).not.toHaveBeenCalled();
      expect(must(await getTrashedRecord(id, "entries", record, manager)).record.title).toBe("Preserved history");
      expect(await sql`SELECT 1 FROM grids.record_purges WHERE base_id=${id}::uuid`).toHaveLength(0);
    } finally {
      noRemoval.mockRestore();
    }
    await sql`UPDATE grids.test_trash_holds SET held=false WHERE base_id=${id}::uuid`;
    must(await purgeRecord(id, "entries", record, { revision: 1 }, manager));
    await sql.begin(async (tx) => {
      await tx`SELECT id FROM grids.bases WHERE id=${id}::uuid FOR UPDATE`;
      expect(code(await checkHoldAdmission(id, tx))).toBe("ok");
    });
    // The Hold cancellation is audited; a later confirmation records a new authorization.
    expect(
      await sql<{ outcome: string }[]>`SELECT outcome FROM audit.events
      WHERE target_id=${id} AND action='grids.record.purge' ORDER BY id`,
    ).toEqual([{ outcome: "allowed" }, { outcome: "denied" }, { outcome: "allowed" }]);
  });

  trashTest(
    "base trash catches up a backlog larger than the fenced drain before placing its marker",
    async () => {
      const { id, engine } = await fresh();
      const { CHANGE_BATCH, CHANGE_ROUNDS } = await import("./change-delivery");
      const count = CHANGE_BATCH * CHANGE_ROUNDS + 1;
      // One bounded fixture transaction generates a real audit/outbox backlog without N round trips.
      await engine.tx({ id: "account:fixture" }, [
        {
          sql: `INSERT INTO entries (id,title,created_at,created_by,updated_at,updated_by)
            SELECT CAST(key AS INTEGER)+1,value,(SELECT now FROM grids_context),(SELECT actor FROM grids_context),
              (SELECT now FROM grids_context),(SELECT actor FROM grids_context) FROM json_each(?)`,
          params: [JSON.stringify(Array.from({ length: count }, (_, i) => `Backlog ${i}`))],
        },
      ]);
      must(await deleteBase(id, manager));
      const [cursor] = await engine.store.query("SELECT CAST(value AS INTEGER) AS id FROM grids_meta WHERE key='events_sent'");
      const [head] = await engine.store.query("SELECT max(id) AS id FROM grids_audit");
      expect(cursor!.id).toBe(head!.id);
      expect(must(await getTrashedBase(id, manager)).deletion.deletionId).toBeDefined();
      must(await restoreTrashedBase(id, { deletionId: must(await getTrashedBase(id, manager)).deletion.deletionId }, manager));
      expect(must(await recordPage(id, "entries", {}, manager)).total).toBe(count);
    },
    30_000,
  );

  trashTest(
    "a slow storage removal returns 503 and keeps its retryable purge intent",
    async () => {
      const { id } = await fresh();
      must(await deleteBase(id, manager));
      const { deletion } = must(await getTrashedBase(id, manager));
      installPurgeGuard(async () => ok());
      const remove = spyOn(PlatformHost.prototype, "remove").mockImplementation(async (_name, options) => {
        const signal = options?.signal;
        if (!signal) throw new Error("Missing purge timeout");
        await new Promise<void>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          signal.throwIfAborted();
        });
      });
      try {
        expect(status(await purgeBase(id, { deletionId: deletion.deletionId }, manager))).toBe(503);
        expect(must(await getTrashedBase(id, manager)).purgeStartedAt).not.toBeNull();
      } finally {
        remove.mockRestore();
      }
      must(await purgeBase(id, { deletionId: deletion.deletionId }, manager));
    },
    15_000,
  );

  trashTest("group references resolve in the same statement as request identities", async () => {
    const id = testUuid();
    await sql`INSERT INTO auth.groups (id, cn, name, provider) VALUES (${id}::uuid, ${id}, 'Review team', 'local')`;
    const meter = await meterSql();
    try {
      const statements = await meter.during(async () => {
        const named = await people([`group:${id}`, `account:${manager.actor.kind === "user" ? manager.actor.user.id : ""}`]);
        expect(named.get(`group:${id}`)).toEqual({ id: `group:${id}`, name: "Review team", kind: "group" });
      });
      expect(statements).toHaveLength(1);
    } finally {
      await meter.close();
    }
  });

  trashTest("purge serializes with a Hold mutation on the same base lock", async () => {
    const { id } = await fresh();
    const row: Row = must(await createRecord(id, "entries", { title: "Held" }, manager)).record;
    must(await deleteRecord(id, "entries", String(row.id), { revision: 0 }, manager));
    let release!: () => void;
    let reached!: () => void;
    const locked = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const holding = sql.begin(async (tx) => {
      await tx`SELECT id FROM grids.bases WHERE id=${id}::uuid FOR UPDATE`;
      reached();
      await wait;
      await tx`INSERT INTO grids.test_trash_holds VALUES (${id}::uuid,true)`;
    });
    await locked;
    let guardEntered = false;
    installPurgeGuard(async (target, { tx }) => {
      guardEntered = true;
      const [hold] = await tx<{ held: boolean }[]>`SELECT held FROM grids.test_trash_holds WHERE base_id=${target.baseId}::uuid`;
      return hold?.held ? fail({ code: "PURGE_HELD", status: 409, message: "Hold." }) : ok();
    });
    const purging = purgeRecord(id, "entries", String(row.id), { revision: 1 }, manager);
    try {
      // The base lock forces the guard to observe the Hold's committed state.
      let waiting = 0;
      for (let turn = 0; turn < 100 && !waiting && !guardEntered; turn++) {
        const [row] = await sql<
          { n: number }[]
        >`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%grids.bases%FOR UPDATE%'`;
        waiting = row!.n;
        if (!waiting && !guardEntered) await Bun.sleep(20);
      }
      expect(guardEntered).toBe(false);
      expect(waiting).toBeGreaterThan(0);
      release();
      await holding;
      expect(code(await purging)).toBe("PURGE_HELD");
      expect(must(await getTrashedRecord(id, "entries", String(row.id), manager)).record.id).toBe(row.id);
    } finally {
      release();
      await holding;
      await purging;
    }
  });

  trashTest("a base purge removes one bounded page of storage and resumes the same intent", async () => {
    const { id } = await fresh();
    for (let at = 0; at < 21; at++) await host.create(`${id}:g1.${testUuid()}`);
    must(await deleteBase(id, manager));
    const { deletion } = must(await getTrashedBase(id, manager));
    installPurgeGuard(async () => ok());
    const removes = spyOn(PlatformHost.prototype, "remove");
    try {
      expect(code(await purgeBase(id, { deletionId: deletion.deletionId }, manager))).toBe("PURGE_PENDING");
      expect(removes).toHaveBeenCalledTimes(20);
    } finally {
      removes.mockRestore();
    }
    expect(must(await getTrashedBase(id, manager)).purgeStartedAt).not.toBeNull();
    must(await purgeBase(id, { deletionId: deletion.deletionId }, manager));
    expect(await host.copies(id)).toEqual([]);
  });

  trashTest("trash cursors survive purging the previous base; scopes and lost grants still limit trash reads", async () => {
    const { id } = await fresh();
    const accountId = testUuid();
    await sql`INSERT INTO auth.service_accounts (id,name,kind,app_id,resource_type,resource_id) VALUES (${accountId}::uuid,'Trash reader','resource_bound','grids','base',${id})`;
    const account = ServiceAccountSchema.parse({
      id: accountId,
      name: "Trash reader",
      owner: { kind: "resource", ref: { type: "grids.base", id: id } },
      access: "own",
      managedBy: null,
      status: "active",
      appId: "grids",
      resourceType: "base",
      resourceId: id,
      createdBy: null,
      createdAt: "2026-12-03T12:00:00Z",
    });
    const bound: BaseCaller = testCaller({
      actor: { kind: "service_account", serviceAccount: account, delegatedUser: null, scopes: ["grids:read"] },
      accessSubject: { type: "service_account", serviceAccountId: accountId },
    });
    must(
      await grantBaseAccess({
        baseId: id,
        principal: { type: "service_account", serviceAccountId: accountId },
        permission: "read",
        caller: manager,
      }),
    );
    must(await deleteBase(id, manager));
    // An account of the base cannot restore it, so nothing of it is there in the trash.
    expect(status(await getTrashedBase(id, bound))).toBe(404);
    expect(must(await listTrashedBases(bound)).entries).toEqual([]);
    const all = must(await listTrashedBases(manager));
    expect(all.entries.length).toBeGreaterThan(1);
    const first = must(await listTrashedBases(manager, { limit: 1 }));
    installPurgeGuard(async () => ok());
    must(await purgeBase(first.entries[0]!.base.id, { deletionId: first.entries[0]!.deletion.deletionId }, manager));
    const next = must(await listTrashedBases(manager, { limit: 1, after: first.next! }));
    expect(next.entries[0]!.base.id).toBe(all.entries[1]!.base.id);
    const remaining = next.entries[0]!.base.id;
    if (reader.accessSubject.type !== "user") throw new Error("fixture");
    await sql`UPDATE auth.access SET permission='none' WHERE id IN (SELECT access_id FROM grids.base_access WHERE base_id=${remaining}::uuid) AND user_id=${reader.accessSubject.userId}::uuid`;
    expect(status(await getTrashedBase(remaining, testCaller(reader)))).toBe(404);
    expect(must(await listTrashedBases(reader)).entries.some((entry) => entry.base.id === remaining)).toBe(false);
    const meter = await meterSql();
    try {
      expect(
        (
          await meter.during(async () => {
            must(await listTrashedBases(manager));
          })
        ).length,
      ).toBe(1);
    } finally {
      await meter.close();
    }
  });
});
