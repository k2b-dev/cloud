import { afterAll, beforeAll, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { User } from "@k2b/cloud/contracts";
import { coreSettings } from "@k2b/cloud/services";
import * as rsqlConnection from "@k2b/cloud/services/rsql";
import { rsqlHandleFixture } from "@k2b/cloud/services/rsql.test-fixture";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { databaseSuite, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { migrate as migrateCode } from "../migrate/core/code";
import type { CodeContext } from "./access";
import { readCodeAiDay } from "./ai-budget";
import { readCodeDatabaseUsage, readCodeDetails } from "./database";
import { codeDatabaseOwnerCapacity, reserveCodeDatabaseCapacity } from "./database-budget";
import type { CodeDatabaseClient } from "./database-client";
import { exportCodeDatabase } from "./database-export";
import { resolveCodePermissions } from "./permissions";
import { CODE_SETTINGS, codeSettings } from "./settings";

const fixed = new Date("2026-11-11T12:00:00.000Z");
const ownerId = "11111111-1111-4111-8111-111111111111";
const readerId = "22222222-2222-4222-8222-222222222222";
const adminId = "33333333-3333-4333-8333-333333333333";
const context = (id: string): CodeContext => {
  const user: User = {
    id,
    uid: id,
    roles: id === adminId ? ["admin"] : [],
    provider: "local",
    profile: "user",
    givenname: "Test",
    sn: "Owner",
    displayName: "Test Owner",
    mail: null,
    avatarHash: null,
    ipa: null,
    accountExpires: null,
    lastLoginLocal: null,
    memberofGroup: [],
    memberofGroupIds: [],
    manages: [],
    managesGroupIds: [],
  };
  return {
    authority: { actor: { kind: "user", user }, accessSubject: { type: "user", userId: id }, credentialKind: "session", scopes: [] },
  };
};

databaseSuite()("Code database owner capacity and export", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  let settings: ReturnType<typeof spyOn<typeof codeSettings, "get">>;
  let configuration: ReturnType<typeof spyOn<typeof rsqlConnection, "connectRsql">>;
  let ordinal = 0;
  const exported: string[] = [];
  let ownerLimit = 1048576000;
  const client: CodeDatabaseClient = {
    create: async () => {},
    configure: async () => {},
    execute: async () => [],
    size: async () => 4096,
    remove: async () => {},
    async export(namespace) {
      exported.push(namespace);
      return new Response(new Uint8Array(4096));
    },
  };
  async function code(state = "draft", databaseDeclared = false) {
    const id = `c_db${String(++ordinal).padStart(4, "0")}`;
    await sql`INSERT INTO code.codes(id,owner_kind,owner_user_id,title,state) VALUES(${id},'person',${ownerId}::uuid,'Database fixture',${state})`;
    if (databaseDeclared)
      await sql`INSERT INTO code.versions(code_id,number,source_files,bundle,source_hash,bundle_hash,manifest,source_bytes,bundle_bytes)
      VALUES(${id},1,'{}','fixture',${"a".repeat(64)},${"b".repeat(64)},'{"database":true}',0,7)`;
    return id;
  }
  async function mapping(id: string, bytes = 104857600) {
    await sql`INSERT INTO code.databases(code_id,namespace,server_url,reserved_bytes,connected)
      VALUES(${id},${`code_${id}`},'http://rsql.test',${bytes},TRUE)`;
  }
  beforeAll(async () => {
    setSystemTime(fixed);
    // The full schema: the Code read also sums the AI ledger for today's AI allowance.
    database = await useMigratedDatabase("core_code_database_capacity");
    await migrateCode();
    await migrateCode(); // Additive and restart-safe.
    for (const [id, name] of [
      [ownerId, "owner"],
      [readerId, "reader"],
      [adminId, "admin"],
    ])
      await sql`INSERT INTO auth.users(id,uid,provider,profile,admin) VALUES(${id}::uuid,${name},'local','user',${id === adminId})`;
    settings = spyOn(codeSettings, "get").mockImplementation(async (key) =>
      key === "core.code.database_owner_bytes" ? ownerLimit : CODE_SETTINGS[key].default,
    );
    const values = {
      "rsql.url": "http://rsql.test",
      "rsql.api_token": "fixture-token",
      "rsql.allowed_targets": ["rsql.test"],
    };
    configuration = spyOn(rsqlConnection, "connectRsql").mockReturnValue(rsqlHandleFixture(values["rsql.url"]));
  });
  beforeEach(async () => {
    await sql`DELETE FROM code.codes`;
    exported.length = 0;
    ownerLimit = 1048576000;
  });
  afterAll(async () => {
    settings?.mockRestore();
    configuration?.mockRestore();
    setSystemTime();
    await database?.drop();
  });

  test("owner admission counts every existing database and permits only one concurrent reservation at the remaining capacity", async () => {
    const first = await code(),
      second = await code(),
      third = await code();
    await mapping(first, ownerLimit - 104857600);
    const reserve = (id: string) =>
      sql.begin(async (tx) => {
        const capacity = await reserveCodeDatabaseCapacity(tx, id, 104857600, ownerLimit, true);
        await tx`INSERT INTO code.databases(code_id,namespace,server_url,reserved_bytes) VALUES(${id},${`code_${id}`},'http://rsql.test',${capacity})`;
      });
    const results = await Promise.allSettled([reserve(second), reserve(third)]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(await codeDatabaseOwnerCapacity(sql, first)).toBe(ownerLimit);
    const missing = (await sql`SELECT code_id FROM code.databases WHERE code_id=${second}`).length ? third : second;
    await expect(reserve(missing)).rejects.toMatchObject({ code: "code_db_owner_full" });
    ownerLimit *= 2;
    await reserve(missing);
    expect((await readCodeDatabaseUsage(first, () => client)).owner?.limit).toBe(ownerLimit);
  });

  test("existing reservations survive lowered owner limits and legacy mappings remain writable", async () => {
    const id = await code();
    await mapping(id, 1073741824);
    ownerLimit = 1048576000;
    expect(await sql.begin((tx) => reserveCodeDatabaseCapacity(tx, id, 104857600, ownerLimit, true))).toBe(1073741824);
    ownerLimit = 1;
    expect(await sql.begin((tx) => reserveCodeDatabaseCapacity(tx, id, 104857600, ownerLimit, true))).toBe(1073741824);
    await sql`UPDATE code.databases SET reserved_bytes=104857600 WHERE code_id=${id}`;
    // A higher requested per-Code ceiling cannot take reads away from an existing database.
    expect(await sql.begin((tx) => reserveCodeDatabaseCapacity(tx, id, 1073741824, ownerLimit, false))).toBe(104857600);
    await expect(sql.begin((tx) => reserveCodeDatabaseCapacity(tx, id, 1073741824, ownerLimit, true))).rejects.toMatchObject({
      code: "code_db_owner_full",
    });
  });

  test("unfinished provisioning keeps its committed ceiling without waiting for its mapping lock", async () => {
    const id = await code();
    await mapping(id);
    await sql`UPDATE code.databases SET connected=FALSE WHERE code_id=${id}`;
    await sql.begin(async (provisioner) => {
      await provisioner`SELECT code_id FROM code.databases WHERE code_id=${id} FOR UPDATE`;
      await sql.begin(async (admission) => {
        await admission`SET LOCAL lock_timeout='250ms'`;
        expect(await reserveCodeDatabaseCapacity(admission, id, 209715200, ownerLimit, true)).toBe(104857600);
      });
    });
  });

  test("ordinary calls do not contend with an owner's in-flight capacity reservation", async () => {
    const id = await code();
    await mapping(id);
    const [owner] = await sql<
      { key: string }[]
    >`SELECT jsonb_build_array(owner_kind,owner_user_id,owner_type,owner_id,owner_app_id)::text AS key
      FROM code.codes WHERE id=${id}`;
    await sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`core.code.database-owner:${owner!.key}`},0))`;
      await sql.begin(async (ordinary) => {
        await ordinary`SET LOCAL statement_timeout='1s'`;
        expect(await reserveCodeDatabaseCapacity(ordinary, id, 104857600, ownerLimit, true)).toBe(104857600);
      });
    });
  });

  test("owner and administrator export the same mapped snapshot, a shared reader cannot, and no export creates a database", async () => {
    const id = await code("active", true);
    await mapping(id);
    const [grant] = await sql<{ id: string }[]>`INSERT INTO auth.access(user_id,permission) VALUES(${readerId}::uuid,'read') RETURNING id`;
    await sql`INSERT INTO code.shares(code_id,access_id) VALUES(${id},${grant!.id}::uuid)`;
    for (const caller of [ownerId, adminId]) {
      const response = await exportCodeDatabase(id, await resolveCodePermissions(id, context(caller), "read"), () => client);
      expect(response.headers.get("content-disposition")).toBe(`attachment; filename="${id}.sqlite"`);
      expect((await response.arrayBuffer()).byteLength).toBe(4096);
    }
    await expect(
      (async () => exportCodeDatabase(id, await resolveCodePermissions(id, context(readerId), "read"), () => client))(),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(exported).toEqual([`code_${id}`, `code_${id}`]);
    const reader = await readCodeDetails(id, await resolveCodePermissions(id, context(readerId), "read"));
    expect(reader.code.database.owner).toBeUndefined();
    expect(reader.code.database.canExport).toBe(false);
    const empty = await code();
    await expect(
      (async () => exportCodeDatabase(empty, await resolveCodePermissions(empty, context(ownerId), "read"), () => client))(),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await sql`SELECT code_id FROM code.databases WHERE code_id=${empty}`).toHaveLength(0);
  });

  test("the Code read reports today's AI cost against the daily allowance, to readers too, in two statements", async () => {
    const id = await code("active", true);
    const other = await code("active", true);
    const [grant] = await sql<{ id: string }[]>`INSERT INTO auth.access(user_id,permission) VALUES(${readerId}::uuid,'read') RETURNING id`;
    await sql`INSERT INTO code.shares(code_id,access_id) VALUES(${id},${grant!.id}::uuid)`;
    const read = coreSettings.get.bind(coreSettings);
    const timeZone = spyOn(coreSettings, "get").mockImplementation(((key: string, ...rest: unknown[]) =>
      key === "app.timezone" ? Promise.resolve("UTC") : read(key, ...(rest as []))) as typeof coreSettings.get);
    // The day is the database's; yesterday and another Code never count.
    const [period] = await sql<{ day: string }[]>`SELECT (clock_timestamp() AT TIME ZONE 'UTC')::date::text AS day`;
    const day = period!.day;
    const limitUsd = CODE_SETTINGS["core.code.ai_daily_budget_usd"].default;
    await sql`DELETE FROM code.ai_daily_budget`;
    await sql`INSERT INTO code.ai_daily_budget(day,scope_kind,scope_key,reference_cost) VALUES
      (${day}::date,'code',${id},0.1),(${day}::date-1,'code',${id},0.4),(${day}::date,'code',${other},0.3),(${day}::date,'owner','["person"]',0.2)`;
    const call = (codeId: string, cost: string | null, age = "0 seconds") =>
      sql`INSERT INTO ai.inference_calls(id,user_id,model_profile_id,kind,task,provider_model,code_id,pricing,cost,started_at,finished_at,lease_expires_at)
        VALUES(${crypto.randomUUID()}::uuid,${ownerId}::uuid,'fixture','chat','chat','fixture',${codeId},'{"inputPerMillion":3,"outputPerMillion":6}',
          ${cost}::numeric,clock_timestamp()-${age}::interval,clock_timestamp(),clock_timestamp())`;
    try {
      await call(id, "0.02");
      await call(id, "0.5", "1 day");
      await call(other, "0.5");
      for (const caller of [ownerId, readerId])
        expect((await readCodeDetails(id, await resolveCodePermissions(id, context(caller), "read"))).code.ai).toEqual({
          spentUsd: 0.12,
          limitUsd,
        });
      const meter = await meterSql();
      try {
        const statements = await meter.during(() => readCodeAiDay(id, { code: 1, timeZone: "UTC" }, sql));
        expect(statements).toHaveLength(2);
      } finally {
        await meter.close();
      }
      // The day is read through the Code's index, not by scanning every call of the installation's day.
      const [index] = await sql<
        { indexdef: string }[]
      >`SELECT indexdef FROM pg_indexes WHERE schemaname='ai' AND indexname='inference_calls_code'`;
      expect(index?.indexdef).toContain("(code_id, started_at) WHERE (code_id IS NOT NULL)");
      // A priced call without a known cost: admission refuses the Code's chat runs, so no number is shown.
      await call(id, null);
      expect((await readCodeDetails(id, await resolveCodePermissions(id, context(ownerId), "read"))).code.ai).toEqual({
        spentUsd: null,
        limitUsd,
      });
    } finally {
      timeZone.mockRestore();
      await sql`DELETE FROM ai.inference_calls`;
      await sql`DELETE FROM code.ai_daily_budget`;
    }
  });
});
