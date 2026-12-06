import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { UserSchema } from "@k2b/cloud/contracts";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { suiteFor, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { basePermission, basePrincipalCondition, managedV2Bases } from "./access";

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
      await sql`INSERT INTO grids.v2_bases(id,name) VALUES(${id}::uuid,'Batch base')`;
      const [grant] = await sql<
        { id: string }[]
      >`INSERT INTO auth.access(user_id,permission) VALUES(${personId}::uuid,'admin') RETURNING id`;
      await sql`INSERT INTO grids.v2_base_access(base_id,access_id) VALUES(${id}::uuid,${grant!.id}::uuid)`;
    }
  }, 120_000);
  afterAll(async () => {
    await database?.drop();
  });
  test("fifty owners cost one grouped statement and repeat the canonical admin decision after changes", async () => {
    const meter = await meterSql();
    try {
      const statements = await meter.during(async () => {
        expect((await managedV2Bases(ids, caller)).map((row) => row.id).sort()).toEqual([...ids].sort());
      });
      expect(statements).toHaveLength(1);
    } finally {
      await meter.close();
    }
    await sql.begin(async (tx) => {
      await tx`SET LOCAL enable_seqscan=off`;
      const plan = await tx`EXPLAIN SELECT b.id,b.name FROM grids.v2_bases b
        WHERE b.id=ANY(${tx.array(ids, "uuid")}) AND b.deleted_at IS NULL AND EXISTS (
          SELECT 1 FROM grids.v2_base_access ba JOIN auth.access a ON a.id=ba.access_id
          WHERE ba.base_id=b.id AND a.permission='admin' AND ${basePrincipalCondition(caller.accessSubject)}) ORDER BY b.id`;
      const text = JSON.stringify(plan);
      expect(text).toContain("v2_bases_pkey");
      expect(text).toContain("v2_base_access_pkey");
      console.info("Grids Code owner batch EXPLAIN", text);
    });
    expect(await basePermission(ids[0]!, caller)).toBe("admin");
    await sql`UPDATE auth.access SET permission='write' WHERE id IN (SELECT access_id FROM grids.v2_base_access WHERE base_id=${ids[0]!}::uuid)`;
    expect(await basePermission(ids[0]!, caller)).toBe("write");
    expect(await managedV2Bases([ids[0]!], caller)).toEqual([]);
    await sql`UPDATE grids.v2_bases SET deleted_at=now() WHERE id=${ids[1]!}::uuid`;
    expect(await basePermission(ids[1]!, caller)).toBe("none");
    expect(await managedV2Bases([ids[1]!, crypto.randomUUID()], caller)).toEqual([]);
    const other = { ...caller, accessSubject: { type: "user" as const, userId: crypto.randomUUID() } };
    expect(await managedV2Bases(ids, other)).toEqual([]);
  });
});
