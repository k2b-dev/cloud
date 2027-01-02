import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { ServiceAccountSchema, UserSchema } from "@k2b/cloud/contracts";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { gridsCapabilities } from "../capabilities";
import { type BaseCaller, basePrincipalCondition, lookupManagedV2Bases, managedV2Bases, requireBase } from "./access";
import { testCaller } from "./access.test-fixture";

type PlanNode = {
  "Node Type": string;
  "Relation Name"?: string;
  "Index Cond"?: string;
  "Recheck Cond"?: string;
  Plans?: PlanNode[];
};

suiteFor("database")("Grids Code owner management batch", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  const personId = crypto.randomUUID();
  const ids = Array.from({ length: 50 }, () => crypto.randomUUID());
  const caller = {
    actor: {
      kind: "user" as const,
      user: UserSchema.parse({
        id: personId,
        uid: personId,
        provider: "local",
        profile: "user",
        roles: ["user"],
        displayName: "Batch reader",
        givenname: "Batch",
        sn: "Reader",
        mail: null,
        avatarHash: null,
        ipa: null,
        accountExpires: null,
        lastLoginLocal: null,
        memberofGroup: [],
        memberofGroupIds: [],
        manages: [],
        managesGroupIds: [],
      }),
    },
    accessSubject: { type: "user" as const, userId: personId },
  };
  beforeAll(async () => {
    database = await useMigratedDatabase("grids_code_owner_batch");
    await sql`INSERT INTO auth.users(id,uid,provider,profile) VALUES(${personId}::uuid,${personId},'local','user')`;
    for (const id of ids) {
      await sql`INSERT INTO grids.bases(id,name) VALUES(${id}::uuid,'Batch base')`;
      const [grant] = await sql<
        { id: string }[]
      >`INSERT INTO auth.access(user_id,permission) VALUES(${personId}::uuid,'admin') RETURNING id`;
      await sql`INSERT INTO grids.base_access(base_id,access_id) VALUES(${id}::uuid,${grant!.id}::uuid)`;
    }
  }, 120_000);
  afterAll(async () => {
    await database?.drop();
  });
  test("owner lookup matches exact case-insensitive names and IDs, with live grants and a bounded ambiguity witness", async () => {
    const first = ids[2]!;
    const second = ids[3]!;
    await sql`UPDATE grids.bases SET name='Werkstatt' WHERE id=ANY(${sql.array([first, second], "uuid")})`;
    expect((await lookupManagedV2Bases("werkstatt", caller)).map((row) => row.id).sort()).toEqual([first, second].sort());
    expect((await lookupManagedV2Bases(first, caller)).map((row) => row.id)).toEqual([first]);
    expect(await lookupManagedV2Bases("Werk", caller)).toEqual([]);
    const outsider = { ...caller, accessSubject: { type: "user" as const, userId: "22222222-2222-4222-8222-222222222222" } };
    expect(await lookupManagedV2Bases("Werkstatt", outsider)).toEqual([]);
    const accountId = "44444444-4444-4444-8444-444444444444";
    await sql`INSERT INTO auth.service_accounts(id,name,kind,app_id,resource_type,resource_id)
      VALUES(${accountId}::uuid,'Lookup fixture','resource_bound','grids','base',${first})`;
    const account = ServiceAccountSchema.parse({
      id: accountId,
      name: "Lookup fixture",
      owner: { kind: "resource", ref: { type: "grids.base", id: first } },
      access: "own",
      managedBy: null,
      status: "active",
      appId: "grids",
      resourceType: "base",
      resourceId: first,
      createdBy: null,
      createdAt: "2026-12-01T00:00:00Z",
    });
    for (const [id, permission] of [
      [first, "admin"],
      [second, "write"],
    ]) {
      const [grant] = await sql<
        { id: string }[]
      >`INSERT INTO auth.access(service_account_id,permission) VALUES(${accountId}::uuid,${permission}::auth.permission_level) RETURNING id`;
      await sql`INSERT INTO grids.base_access(base_id,access_id) VALUES(${id}::uuid,${grant!.id}::uuid)`;
    }
    const bound: BaseCaller = testCaller({
      actor: { kind: "service_account", serviceAccount: account, delegatedUser: null, scopes: ["grids:admin"] },
      accessSubject: { type: "service_account", serviceAccountId: accountId },
    });
    expect((await lookupManagedV2Bases("Werkstatt", bound)).map((row) => row.id)).toEqual([first]);
    expect(await lookupManagedV2Bases(second, bound)).toEqual([]);
    if (bound.actor.kind !== "service_account") throw new Error("Expected the fixture service account");
    expect(await lookupManagedV2Bases("Werkstatt", { ...bound, actor: { ...bound.actor, scopes: ["grids:read"] } })).toEqual([]);
    await sql`UPDATE auth.access SET permission='write' WHERE id IN (SELECT access_id FROM grids.base_access WHERE base_id=${second}::uuid)`;
    expect((await lookupManagedV2Bases("Werkstatt", caller)).map((row) => row.id)).toEqual([first]);
    await sql`UPDATE grids.bases SET deleted_at='2026-12-01T00:00:00Z' WHERE id=${first}::uuid`;
    expect(await lookupManagedV2Bases("Werkstatt", caller)).toEqual([]);
    await sql`UPDATE grids.bases SET name='Batch base',deleted_at=NULL WHERE id=ANY(${sql.array([first, second], "uuid")})`;
    await sql`UPDATE auth.access SET permission='admin' WHERE id IN (SELECT access_id FROM grids.base_access WHERE base_id=${second}::uuid)`;
    const extra = "33333333-3333-4333-8333-333333333333";
    await sql`INSERT INTO grids.bases(id,name) VALUES(${extra}::uuid,'Batch base')`;
    const [grant] = await sql<{ id: string }[]>`INSERT INTO auth.access(user_id,permission) VALUES(${personId}::uuid,'admin') RETURNING id`;
    await sql`INSERT INTO grids.base_access(base_id,access_id) VALUES(${extra}::uuid,${grant!.id}::uuid)`;
    expect(await lookupManagedV2Bases("Batch base", caller)).toHaveLength(51);
  });
  test.each([false, true])("an exact base UUID wins over a name match (uppercase: %j), with name fallback", async (uppercase) => {
    const first = ids[4]!;
    const second = ids[5]!;
    const missing = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    try {
      await sql`UPDATE grids.bases SET name=${first} WHERE id=${second}::uuid`;
      expect((await lookupManagedV2Bases(uppercase ? first.toUpperCase() : first, caller)).map((row) => row.id)).toEqual([first]);
      await sql`UPDATE grids.bases SET name=${missing} WHERE id=${second}::uuid`;
      expect((await lookupManagedV2Bases(uppercase ? missing.toUpperCase() : missing, caller)).map((row) => row.id)).toEqual([second]);
    } finally {
      await sql`UPDATE grids.bases SET name='Batch base' WHERE id=${second}::uuid`;
    }
  });
  test("a batch with an owner of the old Grids reads the new bases and leaves the old one out", async () => {
    const read = await gridsCapabilities.queries["code.owner.read"].run(
      {
        owners: [
          { type: "grids.base", id: "AbC123" },
          { type: "grids.base", id: ids[5]! },
        ],
      },
      caller as never,
    );
    expect(read.ok && read.data.data.items).toEqual([{ ref: { type: "grids.base", id: ids[5]! }, title: "Batch base" }]);
  });
  test("fifty owners cost one grouped statement and repeat the canonical admin decision after changes", async () => {
    const meter = await meterSql();
    try {
      const statements = await meter.during(async () => {
        expect((await managedV2Bases(ids, caller)).map((row) => row.id).sort()).toEqual([...ids].sort());
      });
      expect(statements).toHaveLength(1);
      const request = testCaller(caller);
      const checks = await meter.during(async () => {
        expect((await requireBase(ids[0]!, request, "read"))?.id).toBe(ids[0]!);
        expect((await requireBase(ids[0]!, request, "admin"))?.id).toBe(ids[0]!);
      });
      expect(checks).toHaveLength(1);
    } finally {
      await meter.close();
    }
    // Bases of somebody else, so that looking the fifty up costs clearly less than any other way to find them.
    await sql`WITH person AS (
        INSERT INTO auth.users(id,uid,provider,profile) VALUES(gen_random_uuid(),'batch-other','local','user') RETURNING id
      ), pairs AS MATERIALIZED (
        SELECT gen_random_uuid() AS base_id,gen_random_uuid() AS access_id FROM generate_series(1,500)
      ), bases AS (
        INSERT INTO grids.bases(id,name) SELECT base_id,'Another base' FROM pairs
      ), grants AS (
        INSERT INTO auth.access(id,user_id,permission) SELECT pairs.access_id,person.id,'admin' FROM pairs,person
      )
      INSERT INTO grids.base_access(base_id,access_id) SELECT base_id,access_id FROM pairs`;
    await sql`ANALYZE grids.bases, grids.base_access, auth.access`.simple();
    await sql.begin(async (tx) => {
      /** The tables that the batch query reads as a whole: a table scan, or an index walked from end to end. */
      const readWhole = async () => {
        const [plan] = await tx<{ "QUERY PLAN": { Plan: PlanNode }[] }[]>`EXPLAIN (FORMAT JSON) SELECT b.id,b.name FROM grids.bases b
          WHERE b.id=ANY(${tx.array(ids, "uuid")}) AND b.deleted_at IS NULL AND EXISTS (
            SELECT 1 FROM grids.base_access ba JOIN auth.access a ON a.id=ba.access_id
            WHERE ba.base_id=b.id AND a.permission='admin' AND ${basePrincipalCondition(caller.accessSubject)}) ORDER BY b.id`;
        const nodes = [plan!["QUERY PLAN"][0]!.Plan];
        for (const node of nodes) nodes.push(...(node.Plans ?? []));
        const reads = nodes.filter((node) => ["bases", "base_access"].includes(node["Relation Name"] ?? ""));
        expect(new Set(reads.map((node) => node["Relation Name"]))).toEqual(new Set(["bases", "base_access"]));
        return reads
          .filter((node) => !node["Index Cond"] && !node["Recheck Cond"])
          .map((node) => `${node["Relation Name"]}: ${node["Node Type"]}`);
      };
      // Left to itself, Postgres joins the whole tables: it takes the user for the owner of half of all grants. The test
      // guards that an index can serve every lookup, so those joins are off. Which index of base_access Postgres takes
      // depends on the statistics of the moment, and either will do (#6592).
      await tx`SET LOCAL enable_hashjoin=off; SET LOCAL enable_mergejoin=off; SET LOCAL enable_seqscan=off`.simple();
      expect(await readWhole()).toEqual([]);
      // The check names the table once no index may serve the lookup.
      await tx`SET LOCAL enable_seqscan=on; SET LOCAL enable_indexscan=off; SET LOCAL enable_indexonlyscan=off; SET LOCAL enable_bitmapscan=off`.simple();
      expect(await readWhole()).toContain("base_access: Seq Scan");
    });
    expect((await requireBase(ids[0]!, testCaller(caller), "read"))?.permission ?? "none").toBe("admin");
    await sql`UPDATE auth.access SET permission='write' WHERE id IN (SELECT access_id FROM grids.base_access WHERE base_id=${ids[0]!}::uuid)`;
    expect((await requireBase(ids[0]!, testCaller(caller), "read"))?.permission ?? "none").toBe("write");
    expect(await managedV2Bases([ids[0]!], caller)).toEqual([]);
    await sql`UPDATE grids.bases SET deleted_at=now() WHERE id=${ids[1]!}::uuid`;
    expect((await requireBase(ids[1]!, testCaller(caller), "read"))?.permission ?? "none").toBe("none");
    expect(await managedV2Bases([ids[1]!, crypto.randomUUID()], caller)).toEqual([]);
    const other = { ...caller, accessSubject: { type: "user" as const, userId: crypto.randomUUID() } };
    expect(await managedV2Bases(ids, other)).toEqual([]);
  });
});
