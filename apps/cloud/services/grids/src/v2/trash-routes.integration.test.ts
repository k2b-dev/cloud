import { afterAll, beforeAll, describe, expect, setSystemTime, spyOn } from "bun:test";
import { connections, sql } from "@k2b/cloud";
import { ServiceAccountSchema } from "@k2b/cloud/contracts";
import { createAppEventTestHarness } from "@k2b/cloud/events/testing";
import { serviceAccountCredentials } from "@k2b/cloud/services";
import { invalidateSettingsCache, writeKey } from "@k2b/cloud/services/settings/store";
import { ok, type Result } from "@k2b/stdlib";
import { Hono } from "hono";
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
import v2TrashApi from "../api/v2-trash";
import { gridsCapabilities } from "../capabilities";
import { GridsBase } from "../engine/base";
import { applySchema } from "../engine/schema-change";
import { GridsDbError } from "../engine/store";
import { testUuid } from "../integration-test-utils";
import type { BaseCaller } from "./access";
import { testCaller, testIdentity } from "./access.test-fixture";
import { createBase, deleteBase, getTrashedBase, openEngine } from "./bases";
import { PlatformHost } from "./platform-store";
import { createRecord, deleteRecord, getTrashedRecord, listTrashedRecords } from "./records";
import { installRetentionGuards } from "./retention-guard";
import { installPurgeGuard, installRecordPurgeGuard, installSchemaHoldGuard } from "./trash-contracts";
import { trashBasesPage, trashBasesScreenPage, trashRecordsPage } from "./trash-views";

const routeTest = testFor("database", "valkey", "rsql");
const must = <T>(result: Result<T>): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
};
const router = new Hono().route("/api/grids/trash", v2TrashApi);

describe("Grids v2 trash HTTP", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;
  const accountId = crypto.randomUUID();
  const account = ServiceAccountSchema.parse({
    id: accountId,
    name: "Trash API fixture",
    owner: { kind: "organization" },
    access: "own",
    managedBy: null,
    status: "active",
    appId: null,
    resourceType: null,
    resourceId: null,
    createdBy: null,
    createdAt: "2026-12-03T12:00:00Z",
  });
  const caller: BaseCaller = testIdentity({
    actor: { kind: "service_account", serviceAccount: account, delegatedUser: null, scopes: ["grids:admin"] },
    accessSubject: { type: "service_account", serviceAccountId: accountId },
  });
  const tokens = new Map<string, string>();
  const ids: string[] = [];
  beforeAll(async () => {
    if (!testInfra.database || !testInfra.rsql || !testInfra.valkey) return;
    setSystemTime(new Date("2026-12-03T12:00:00Z"));
    database = await useMigratedDatabase("grids_v2_trash_routes");
    await initializeTestPlatform("grids");
    // Code-owner effects use the connection identity, independently of the process identity below.
    expect(connections().appId).toBe("grids");
    clearProcessApplicationId();
    bindProcessApplicationId("grids");
    createAppEventTestHarness("grids", gridsCapabilities);
    await sql`INSERT INTO auth.service_accounts(id,name,kind) VALUES(${accountId}::uuid,'Trash API fixture','standalone')`;
    const url = new URL(requireInfraUrl("rsql"));
    await writeKey("rsql.url", url.toString().replace(/\/+$/, ""));
    await writeKey("rsql.api_token", process.env.RSQL_API_TOKEN ?? "cloud-code-test-token");
    await writeKey("rsql.allowed_targets", [url.hostname]);
    await invalidateSettingsCache(["rsql.url", "rsql.api_token", "rsql.allowed_targets"]);
    for (const scope of ["read", "write", "admin"])
      tokens.set(
        scope,
        must(await serviceAccountCredentials.createApiToken({ serviceAccountId: accountId, name: scope, scopes: [`grids:${scope}`] }))
          .token,
      );
  }, 120_000);
  afterAll(async () => {
    installPurgeGuard();
    if (database) {
      const host = new PlatformHost(async () => 64 * 1024 * 1024);
      for (const id of ids) await host.remove(id).catch(() => undefined);
      clearProcessApplicationId();
      await database.drop();
      setSystemTime();
    }
  }, 120_000);
  const request = (scope: string, path: string, method = "GET", body?: unknown) =>
    router.request(`/api/grids/trash${path}`, {
      method,
      headers: {
        authorization: `Bearer ${tokens.get(scope)}`,
        "x-forwarded-for": uniqueCallerAddress(),
        "content-type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const fixture = async () => {
    const base = must(await createBase({ name: "Trash API" }, caller));
    ids.push(base.id);
    const engine = must(await openEngine(base.id));
    await applySchema(
      engine,
      { id: `service_account:${accountId}` },
      { version: 1, tables: [{ name: "entries", label: "Entries", fields: [{ name: "title", type: "text" }], rules: {} }] },
      { expectVersion: 1, backupName: "trash_api_fixture" },
    );
    const record = must(await createRecord(base.id, "entries", { title: "Draft" }, caller));
    const id = String(record.record.id);
    must(await deleteRecord(base.id, "entries", id, { revision: Number(record.record.revision) }, caller));
    const trashed = must(await getTrashedRecord(base.id, "entries", id, caller));
    return { base: base.id, id, revision: Number(trashed.record.revision), path: `/bases/${base.id}/tables/entries/records` };
  };

  routeTest("real token routes enforce Read, Write and Manage and retain the purge guard", async () => {
    const item = await fixture();
    expect((await request("read", `${item.path}?limit=1`)).status).toBe(200);
    expect((await request("read", `${item.path}/${item.id}/restore`, "POST", { revision: item.revision })).status).toBe(403);
    expect((await request("write", `${item.path}/${item.id}?revision=${item.revision}`, "DELETE")).status).toBe(403);
    installPurgeGuard();
    const refused = await request("admin", `${item.path}/${item.id}?revision=${item.revision}`, "DELETE");
    expect(refused.status).toBe(503);
    expect(await refused.json()).toMatchObject({ code: "PURGE_GUARD_UNAVAILABLE" });
    expect((await request("write", `${item.path}/${item.id}/restore`, "POST", { revision: item.revision })).status).toBe(200);
    expect((await request("admin", `${item.path}/${item.id}/restore`, "POST", { revision: item.revision })).status).toBe(404);
  });

  routeTest("draft totals span pages, include an empty cursor page and follow restoration", async () => {
    const item = await fixture();
    const second = must(await createRecord(item.base, "entries", { title: "Second draft" }, caller));
    must(await deleteRecord(item.base, "entries", String(second.record.id), { revision: 0 }, caller));
    const first = await request("read", `${item.path}?limit=1`);
    expect(first.status).toBe(200);
    const page = await first.json();
    expect(page).toMatchObject({ total: 2, totalCapped: false, entries: [expect.anything()] });
    const next = await request("read", `${item.path}?limit=1&after=${encodeURIComponent(page.next)}`);
    expect(await next.json()).toMatchObject({ total: 2, totalCapped: false });
    expect((await request("write", `${item.path}/${item.id}/restore`, "POST", { revision: item.revision })).status).toBe(200);
    const empty = await request(
      "read",
      `${item.path}?after=${Buffer.from(JSON.stringify([`record:${item.base}:entries`, 999999])).toString("base64url")}`,
    );
    expect(await empty.json()).toMatchObject({ total: 1, totalCapped: false, entries: [], next: null });
  });

  routeTest("restore refusals carry the configured rule message separately from stable codes", async () => {
    const item = await fixture();
    const engine = must(await openEngine(item.base));
    const message = "Jede Rechnung braucht eine Bestellnummer.";
    await applySchema(
      engine,
      { id: `service_account:${accountId}` },
      {
        version: 3,
        tables: [
          {
            name: "entries",
            label: "Entries",
            fields: [
              { name: "title", type: "text" },
              { name: "bestellnummer", type: "text" },
            ],
            rules: { checks: [{ name: "bestellnummer", when: { op: "not", arg: { op: "empty", ref: "bestellnummer" } }, message }] },
          },
        ],
      },
      { expectVersion: 2, backupName: "trash_rule_fixture" },
    );
    const refused = await request("write", `${item.path}/${item.id}/restore`, "POST", { revision: item.revision });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ code: "CHECK", message, details: { rule: "bestellnummer", fields: ["bestellnummer"] } });
    expect(must(await getTrashedRecord(item.base, "entries", item.id, caller)).record.revision).toBe(item.revision);
  });

  routeTest("record pagination and revision fences survive HTTP and allow a guarded purge", async () => {
    const item = await fixture();
    const next = must(await createRecord(item.base, "entries", { title: "Second" }, caller));
    must(await deleteRecord(item.base, "entries", String(next.record.id), { revision: Number(next.record.revision) }, caller));
    const first = await request("read", `${item.path}?limit=1`);
    const page = await first.json();
    expect(page.entries).toHaveLength(1);
    expect(typeof page.next).toBe("string");
    const following = await request("read", `${item.path}?limit=1&after=${encodeURIComponent(page.next)}`);
    expect((await following.json()).entries).toHaveLength(1);
    expect((await request("read", `${item.path}?limit=1001`)).status).toBe(400);
    expect((await request("read", `${item.path}?after=invalid`)).status).toBe(400);
    expect((await request("write", `${item.path}/${item.id}/restore`, "POST", { revision: item.revision - 1 })).status).toBe(409);
    installPurgeGuard(async () => ok());
    expect((await request("admin", `${item.path}/${item.id}?revision=${item.revision}`, "DELETE")).status).toBe(200);
    expect((await request("read", `${item.path}/${item.id}`)).status).toBe(404);
    installPurgeGuard();
  });

  routeTest("a pending draft removal is visible through list and get, refuses restore and can be continued", async () => {
    const item = await fixture();
    installPurgeGuard(async () => ok());
    const failure = spyOn(GridsBase.prototype, "purge").mockRejectedValue(new GridsDbError("Storage offline", "unavailable"));
    try {
      expect((await request("admin", `${item.path}/${item.id}?revision=${item.revision}`, "DELETE")).status).toBe(503);
    } finally {
      failure.mockRestore();
    }
    const listed = await request("read", item.path);
    expect(listed.status).toBe(200);
    expect(typeof (await listed.json()).entries[0].purgeStartedAt).toBe("string");
    const saved = await request("read", `${item.path}/${item.id}`);
    expect(typeof (await saved.json()).purgeStartedAt).toBe("string");
    const meter = await meterSql();
    try {
      expect(
        await meter.during(async () => {
          const row = must(await getTrashedRecord(item.base, "entries", item.id, caller));
          expect(typeof row.purgeStartedAt).toBe("string");
          expect(row.people[`service_account:${accountId}`]?.name).toBe("Trash API fixture");
        }),
      ).toHaveLength(2);
      expect(
        await meter.during(async () => {
          const page = must(await listTrashedRecords(item.base, "entries", { limit: 100 }, caller));
          expect(typeof page.entries[0]?.purgeStartedAt).toBe("string");
        }),
      ).toHaveLength(2);
    } finally {
      await meter.close();
    }
    const restore = await request("write", `${item.path}/${item.id}/restore`, "POST", { revision: item.revision });
    expect(restore.status).toBe(409);
    expect(await restore.json()).toMatchObject({ code: "RECORD_PURGING" });
    expect((await request("admin", `${item.path}/${item.id}?revision=${item.revision}`, "DELETE")).status).toBe(200);
    expect((await request("read", `${item.path}/${item.id}`)).status).toBe(404);
    installPurgeGuard();
  });

  routeTest("an authenticated principal without grants cannot discover or change another principal's trash", async () => {
    const item = await fixture();
    const outsiderId = crypto.randomUUID();
    await sql`INSERT INTO auth.service_accounts(id,name,kind) VALUES(${outsiderId}::uuid,'Ungranted trash reader','standalone')`;
    tokens.set(
      "outsider",
      must(
        await serviceAccountCredentials.createApiToken({
          serviceAccountId: outsiderId,
          name: "No resource grant",
          scopes: ["grids:admin"],
        }),
      ).token,
    );
    for (const [method, suffix, body] of [
      ["GET", "", undefined],
      ["GET", `/${item.id}`, undefined],
      ["POST", `/${item.id}/restore`, { revision: item.revision }],
      ["DELETE", `/${item.id}?revision=${item.revision}`, undefined],
    ] as const)
      expect((await request("outsider", `${item.path}${suffix}`, method, body)).status).toBe(404);
    must(await deleteBase(item.base, caller));
    const deleted = must(await getTrashedBase(item.base, caller));
    // The global list filters inaccessible bases; it does not disclose their existence.
    const list = await request("outsider", "/bases");
    expect(list.status).toBe(200);
    expect((await list.json()).entries).toEqual([]);
    for (const [method, suffix, body] of [
      ["GET", "", undefined],
      ["POST", "/restore", { deletionId: deleted.deletion.deletionId }],
      ["DELETE", `?deletionId=${deleted.deletion.deletionId}`, undefined],
    ] as const)
      expect((await request("outsider", `/bases/${item.base}${suffix}`, method, body)).status).toBe(404);
  });

  routeTest("base trash names actors in a batch, requires Manage and fences the deletion stamp", async () => {
    const item = await fixture();
    must(await deleteBase(item.base, caller));
    const deleted = must(await getTrashedBase(item.base, caller));
    const meter = await meterSql();
    try {
      const statements = await meter.during(async () => {
        const page = must(await trashBasesPage(caller, { limit: 1 }));
        expect(page.entries).toHaveLength(1);
        expect(page.people[`service_account:${accountId}`]?.name).toBe("Trash API fixture");
      });
      expect(statements).toHaveLength(2);
      const screen = await meter.during(async () => {
        const view = must(await trashBasesScreenPage(caller, { limit: 1 }));
        expect(view.page.entries).toHaveLength(1);
        expect(view.bases.length).toBeLessThanOrEqual(1);
      });
      expect(screen).toHaveLength(3);
    } finally {
      await meter.close();
    }
    const path = `/bases/${item.base}`;
    expect((await request("read", "/bases?limit=1")).status).toBe(200);
    expect((await request("write", `${path}/restore`, "POST", { deletionId: deleted.deletion.deletionId })).status).toBe(403);
    expect((await request("admin", `${path}/restore`, "POST", { deletionId: testUuid() })).status).toBe(409);
    expect((await request("admin", `${path}?deletionId=${deleted.deletion.deletionId}`, "DELETE")).status).toBe(503);
    expect((await request("admin", `${path}/restore`, "POST", { deletionId: deleted.deletion.deletionId })).status).toBe(200);
    must(await deleteBase(item.base, caller));
    expect((await request("admin", `${path}?deletionId=${deleted.deletion.deletionId}`, "DELETE")).status).toBe(409);
    const fresh = must(await getTrashedBase(item.base, caller));
    // the guards the process binds at start: a base without holds or periods goes at once
    installRetentionGuards();
    try {
      const purged = await request("admin", `${path}?deletionId=${fresh.deletion.deletionId}`, "DELETE");
      expect(purged.status).toBe(200);
      expect((await request("read", path)).status).toBe(404);
    } finally {
      installSchemaHoldGuard();
      installPurgeGuard();
      installRecordPurgeGuard();
    }
  });

  routeTest("SSR trash data is one bounded authorized read with a fixed SQL budget", async () => {
    const item = await fixture();
    must(await createRecord(item.base, "entries", { title: "Active sidebar count" }, caller));
    const queries: string[] = [];
    const restores: (() => void)[] = [];
    const original = PlatformHost.prototype.open;
    const stores = spyOn(PlatformHost.prototype, "open").mockImplementation(async function (this: PlatformHost, id, signal) {
      const store = await original.call(this, id, signal);
      const query = store.query.bind(store);
      const monitored = spyOn(store, "query").mockImplementation((statement, params) => {
        queries.push(statement);
        return query(statement, params);
      });
      restores.push(() => monitored.mockRestore());
      return store;
    });
    const meter = await meterSql();
    try {
      const statements = await meter.during(async () => {
        const view = must(await trashRecordsPage(item.base, { table: "entries" }, testCaller(caller)));
        expect(view.page?.entries).toHaveLength(1);
        expect(view.table?.fields).toEqual([{ name: "title", type: "text" }]);
        expect(view.base.activity).toEqual([]);
        expect(view.base.tables[0]?.records).toBe(1);
      });
      expect(statements).toHaveLength(5);
      expect(queries.some((query) => query.includes("FROM grids_audit"))).toBe(false);
      const denied = await trashRecordsPage(
        item.base,
        { table: "entries" },
        testCaller({ ...caller, actor: { kind: "service_account", serviceAccount: account, delegatedUser: null, scopes: [] } }),
      );
      expect(denied.ok).toBe(false);
    } finally {
      stores.mockRestore();
      for (const restore of restores) restore();
      await meter.close();
    }
  });
});
