import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { getEffectivePermissions } from "@k2b/cloud/server/services/access";
import { accounts } from "@k2b/cloud/services/accounts";
import { SQL } from "bun";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { createDisposableDatabase, databaseSuite, useFreshDatabase } from "../../../../../scripts/fixtures/test-infra";
import { readCodePolicyGroupsOf } from "../../code/policy";
import { migrate as auth } from "./auth";
import { migrateCoreGroupClosure } from "./group-closure";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const group = async (n: number, provider = "local") => {
  await sql`INSERT INTO auth.groups(id,cn,name,provider) VALUES(${id(n)}::uuid,${`g${n}`},${`g${n}`},${provider})`;
  return id(n);
};
const edge = (parent: number, child: number) => sql`INSERT INTO auth.group_groups_v2 VALUES(${id(parent)}::uuid,${id(child)}::uuid)`;
const oldGroups = (subject: string) => sql<{ group_id: string; provider: string }[]>`
  WITH RECURSIVE memberships(group_id,provider) AS (
    SELECT ug.group_id,g.provider FROM auth.user_groups_v2 ug JOIN auth.groups g ON g.id=ug.group_id
      WHERE ug.user_id=${subject}::uuid
    UNION SELECT e.parent_group_id,g.provider FROM memberships m
      JOIN auth.group_groups_v2 e ON e.child_group_id=m.group_id
      JOIN auth.groups g ON g.id=e.parent_group_id AND g.provider=m.provider
  ) SELECT * FROM memberships ORDER BY group_id`;
const newGroups = (subject: string) => sql<{ group_id: string; provider: string }[]>`
  SELECT * FROM auth.user_group_ids(${subject}::uuid) ORDER BY group_id`;
const assertClosure = async () => {
  // Independent full rebuild oracle: compare both directions, including extra paths.
  const differences = await sql`
    WITH RECURSIVE expected(ancestor_id,descendant_id) AS (
      SELECT id,id FROM auth.groups WHERE provider='local'
      UNION SELECT p.ancestor_id,e.child_group_id FROM expected p
        JOIN auth.group_groups_v2 e ON e.parent_group_id=p.descendant_id
        JOIN auth.groups g ON g.id=e.child_group_id AND g.provider='local'
    ) (SELECT * FROM expected EXCEPT SELECT * FROM auth.core_group_closure)
      UNION ALL (SELECT * FROM auth.core_group_closure EXCEPT SELECT * FROM expected)`;
  expect(differences).toEqual([]);
};
const assertPolicy = async (subject: string) => {
  const rows = await sql<{ id: string; provider: string; ancestor_id: string }[]>`
    WITH RECURSIVE members(id) AS (
      SELECT group_id FROM auth.user_groups_v2 WHERE user_id=${subject}::uuid
      UNION SELECT g.id FROM auth.ipa_user_effective_groups m JOIN auth.groups g ON g.provider='ipa' AND g.name=m.group_name
        WHERE m.user_id=${subject}::uuid
      UNION SELECT e.parent_group_id FROM members m JOIN auth.groups child ON child.id=m.id
        JOIN auth.group_groups_v2 e ON e.child_group_id=m.id
        JOIN auth.groups parent ON parent.id=e.parent_group_id AND parent.provider=child.provider WHERE child.provider<>'ipa'
    ), ancestry(id,ancestor_id) AS (
      SELECT id,id FROM members
      UNION SELECT a.id,e.parent_group_id FROM ancestry a JOIN auth.groups child ON child.id=a.ancestor_id
        JOIN auth.group_groups_v2 e ON e.child_group_id=a.ancestor_id
        JOIN auth.groups parent ON parent.id=e.parent_group_id AND parent.provider=child.provider WHERE child.provider<>'ipa'
    ) SELECT a.id,g.provider,a.ancestor_id FROM ancestry a JOIN auth.groups g ON g.id=a.id`;
  const expectedGroups = [...new Map(rows.map((r) => [r.id, { id: r.id, provider: r.provider }])).values()];
  const result = (await readCodePolicyGroupsOf([subject])).get(subject)!;
  expect(result.groups.toSorted((a, b) => a.id.localeCompare(b.id))).toEqual(expectedGroups.toSorted((a, b) => a.id.localeCompare(b.id)));
  expect(result.ancestors.toSorted((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))).toEqual(
    rows.map((r) => ({ groupId: r.id, ancestorId: r.ancestor_id })).toSorted((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
  );
};

databaseSuite()("transactional Core group closure", () => {
  let database: Awaited<ReturnType<typeof useFreshDatabase>>;
  beforeAll(async () => {
    database = await useFreshDatabase("core_group_closure");
    await auth();
  });
  beforeEach(async () => {
    await sql`DELETE FROM auth.groups`;
    await sql`DELETE FROM auth.users`;
  });
  afterAll(async () => {
    await database?.drop();
  });

  test.each([0x7ab3921, 0x18b6e2, 0xabc123])(
    "seeded DAG %i preserves memberships, permissions, policy and maintained pairs",
    async (initialSeed) => {
      let seed = initialSeed;
      const random = () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 0x100000000;
      };
      for (let n = 1; n <= 48; n++) await group(n);
      for (let parent = 1; parent < 48; parent++)
        for (let child = parent + 1; child <= 48; child++) {
          if (random() < 0.12) await edge(parent, child);
        }
      const subjects = [id(101), id(102), id(103)];
      for (const subject of subjects) {
        await sql`INSERT INTO auth.users(id,uid,provider,profile) VALUES(${subject}::uuid,${subject},'local','user')`;
        for (let n = 1; n <= 48; n++)
          if (random() < 0.2) await sql`INSERT INTO auth.user_groups_v2 VALUES(${subject}::uuid,${id(n)}::uuid)`;
        expect(await newGroups(subject)).toEqual(await oldGroups(subject));
        await assertPolicy(subject);
      }
      const permissions = ["none", "read", "write", "admin"] as const;
      const grants = Array.from({ length: 48 }, (_, i) => ({
        groupId: id(i + 1),
        accessId: id(1000 + i),
        permission: permissions[Math.floor(random() * 4)]!,
      }));
      for (const grant of grants)
        await sql`INSERT INTO auth.access(id,group_id,permission) VALUES(${grant.accessId}::uuid,${grant.groupId}::uuid,${grant.permission}::auth.permission_level)`;
      const assertPermissions = async () => {
        const membership = await Promise.all(subjects.map(async (subject) => new Set((await oldGroups(subject)).map((r) => r.group_id))));
        for (const grant of grants)
          expect(
            await getEffectivePermissions({ accessIds: [grant.accessId], subjects: subjects.map((userId) => ({ type: "user", userId })) }),
          ).toEqual(membership.map((groups) => (groups.has(grant.groupId) ? grant.permission : "none")));
      };
      await assertPermissions();
      await assertClosure();
      // Drop one of several paths, move an edge, remove a group with both parents and children.
      await sql`DELETE FROM auth.group_groups_v2 WHERE parent_group_id IN (${id(1)}::uuid,${id(2)}::uuid)`;
      await assertClosure();
      await sql`UPDATE auth.group_groups_v2 SET parent_group_id=${id(1)}::uuid WHERE parent_group_id=${id(3)}::uuid
      AND child_group_id NOT IN (SELECT child_group_id FROM auth.group_groups_v2 WHERE parent_group_id=${id(1)}::uuid)`;
      await assertClosure();
      await sql`DELETE FROM auth.groups WHERE id=${id(24)}::uuid`;
      await assertClosure();
      await sql`DELETE FROM auth.user_groups_v2 WHERE group_id>${id(30)}::uuid`;
      for (const subject of subjects) {
        expect(await newGroups(subject)).toEqual(await oldGroups(subject));
        await assertPolicy(subject);
      }
      await assertPermissions();
      // Full repair must reproduce exactly the incremental result.
      const before = await sql`SELECT * FROM auth.core_group_closure ORDER BY ancestor_id,descendant_id`;
      await sql`SELECT auth.rebuild_core_group_closure()`;
      expect(await sql`SELECT * FROM auth.core_group_closure ORDER BY ancestor_id,descendant_id`).toEqual(before);
    },
  );

  test("Core, IPA and combined memberships retain old answers, stale projections and IPA cycles", async () => {
    for (const n of [1, 2]) await group(n);
    for (const n of [3, 4]) await group(n, "ipa");
    for (const n of [101, 102, 103])
      await sql`INSERT INTO auth.users(id,uid,provider,profile) VALUES(${id(n)}::uuid,${id(n)},${n === 101 ? "local" : "ipa"},'user')`;
    await edge(1, 2);
    await edge(3, 4);
    await edge(4, 3);
    await sql`INSERT INTO auth.user_groups_v2 VALUES(${id(101)}::uuid,${id(2)}::uuid),(${id(102)}::uuid,${id(4)}::uuid),
      (${id(103)}::uuid,${id(2)}::uuid),(${id(103)}::uuid,${id(4)}::uuid)`;
    await sql`INSERT INTO auth.ipa_user_effective_groups VALUES(${id(102)}::uuid,'g3'),(${id(103)}::uuid,'g3')`;
    for (const subject of [101, 102, 103]) {
      expect(await newGroups(id(subject))).toEqual(await oldGroups(id(subject)));
      await assertPolicy(id(subject));
    }
    // The existing provider guard prohibits both directions of mixed nesting.
    await expect(edge(1, 3)).rejects.toThrow("same provider");
    await expect(edge(3, 1)).rejects.toThrow("same provider");
    await sql`DELETE FROM auth.user_groups_v2 WHERE group_id=${id(4)}::uuid`;
    for (const subject of [102, 103]) {
      expect(await newGroups(id(subject))).toEqual(await oldGroups(id(subject)));
      expect((await newGroups(id(subject))).some((g) => g.provider === "ipa")).toBe(false);
      // Code deliberately still sees the existing IPA projection, as before P3.
      await assertPolicy(id(subject));
    }
    await assertClosure();
  });

  test("multirow inserts, concurrent opposite edges and repeatable-read writers fail closed", async () => {
    for (const n of [1, 2, 3, 4]) await group(n);
    await expect(
      sql`INSERT INTO auth.group_groups_v2 VALUES(${id(1)}::uuid,${id(2)}::uuid),(${id(2)}::uuid,${id(1)}::uuid)`,
    ).rejects.toMatchObject({ constraint: "core_group_closure_acyclic" });
    expect(await sql`SELECT * FROM auth.group_groups_v2`).toHaveLength(0);
    const results = await Promise.allSettled([edge(1, 2), edge(2, 1)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    await assertClosure();
    const stale = await sql.reserve();
    try {
      await stale`BEGIN ISOLATION LEVEL REPEATABLE READ`;
      await stale`SELECT * FROM auth.core_group_closure_state`;
      await edge(1, 3);
      await expect(stale`INSERT INTO auth.group_groups_v2 VALUES(${id(3)}::uuid,${id(4)}::uuid)`).rejects.toMatchObject({ errno: "40001" });
    } finally {
      await stale`ROLLBACK`;
      stale.release();
    }
    await assertClosure();
  });

  test("deep nesting has fixed read statement budgets and measures serialized concurrent writes", async () => {
    const started = performance.now();
    // 128 levels, with two parents at each lower node: many paths, few reachable pairs.
    for (let n = 1; n <= 128; n++) await group(n);
    for (let n = 1; n < 128; n++) {
      await edge(n, n + 1);
      if (n + 2 <= 128) await edge(n, n + 2);
    }
    const subject = id(201);
    await sql`INSERT INTO auth.users(id,uid,provider,profile) VALUES(${subject}::uuid,${subject},'local','user')`;
    await sql`INSERT INTO auth.user_groups_v2 VALUES(${subject}::uuid,${id(128)}::uuid)`;
    await sql`INSERT INTO auth.access(id,group_id,permission) VALUES(${id(1300)}::uuid,${id(1)}::uuid,'write')`;
    const meter = await meterSql();
    try {
      expect(
        await meter.during(async () => {
          expect(await newGroups(subject)).toHaveLength(128);
        }),
      ).toHaveLength(1);
      expect(
        await meter.during(async () => {
          await readCodePolicyGroupsOf([subject]);
        }),
      ).toHaveLength(1);
      expect(
        await meter.during(async () => {
          expect(await getEffectivePermissions({ accessIds: [id(1300)], subjects: [{ type: "user", userId: subject }] })).toEqual([
            "write",
          ]);
        }),
      ).toHaveLength(1);
      expect(
        await meter.during(async () => {
          expect(await accounts.localGroups.getParents({ id: id(128), recursive: true })).toHaveLength(127);
        }),
      ).toHaveLength(2);
    } finally {
      await meter.close();
    }
    const built = performance.now() - started;
    const latencies: number[] = [];
    const concurrent = performance.now();
    for (let batch = 0; batch < 8; batch++)
      await Promise.all(
        Array.from({ length: 8 }, async (_, i) => {
          const n = 300 + batch * 8 + i;
          await group(n);
          const start = performance.now();
          await edge(n, 1);
          latencies.push(performance.now() - start);
        }),
      );
    const elapsed = performance.now() - concurrent;
    await assertClosure();
    latencies.sort((a, b) => a - b);
    console.log(
      JSON.stringify({
        closureMeasurement: {
          levels: 128,
          buildMs: Math.round(built),
          writers: 8,
          writes: 64,
          elapsedMs: Math.round(elapsed),
          p50Ms: Math.round(latencies[32]!),
          p95Ms: Math.round(latencies[60]!),
        },
      }),
    );
    const migration = performance.now();
    await sql`DELETE FROM auth.core_group_closure`;
    await sql`UPDATE auth.core_group_closure_state SET initialized=false`;
    const installed = await migrateCoreGroupClosure();
    console.log(JSON.stringify({ closureBackfillMs: Math.round(performance.now() - migration), lockMs: Math.round(installed.lockMs) }));
    await assertClosure();
    await migrateCoreGroupClosure();
    await assertClosure();
  }, 30_000);

  test("transaction rollback and truncation keep no stale paths", async () => {
    await group(1);
    await group(2);
    await expect(
      sql.begin(async (tx) => {
        await tx`INSERT INTO auth.group_groups_v2 VALUES(${id(1)}::uuid,${id(2)}::uuid)`;
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    await assertClosure();
    await edge(1, 2);
    await sql`TRUNCATE auth.group_groups_v2`;
    await assertClosure();
  });

  test("multirow rewiring and provider transitions rebuild the final Core graph", async () => {
    for (let n = 1; n <= 6; n++) await group(n);
    await edge(1, 2);
    await edge(3, 4);
    // The first new edge reverses a path removed by the other updated row.
    // Checking it against the old closure would reject this valid final DAG.
    await sql`UPDATE auth.group_groups_v2 SET
      parent_group_id=CASE WHEN parent_group_id=${id(1)}::uuid THEN ${id(4)}::uuid ELSE ${id(5)}::uuid END,
      child_group_id=CASE WHEN parent_group_id=${id(1)}::uuid THEN ${id(3)}::uuid ELSE ${id(6)}::uuid END`;
    await assertClosure();
    await expect(sql`UPDATE auth.groups SET provider='ipa' WHERE id=${id(4)}::uuid`).rejects.toThrow("same provider");
    await assertClosure();
    await sql`UPDATE auth.groups SET provider='ipa' WHERE id IN (${id(3)}::uuid,${id(4)}::uuid)`;
    await assertClosure();
    expect(await sql`SELECT * FROM auth.core_group_closure WHERE ancestor_id IN (${id(3)}::uuid,${id(4)}::uuid)`).toHaveLength(0);
    await sql`UPDATE auth.groups SET provider='local' WHERE id IN (${id(3)}::uuid,${id(4)}::uuid)`;
    await assertClosure();
    // Concurrent deletion and insertion must agree with the committed graph.
    await Promise.allSettled([sql`DELETE FROM auth.groups WHERE id=${id(3)}::uuid`, edge(3, 5)]);
    await assertClosure();
  });

  test("a legacy cycle rolls installation back atomically; repair and repeated installation preserve old writers", async () => {
    const legacy = await createDisposableDatabase("legacy_group_closure");
    const db = new SQL(legacy.url);
    try {
      await db`CREATE SCHEMA auth`.simple();
      await db`CREATE TABLE auth.groups(id uuid PRIMARY KEY,provider text NOT NULL)`.simple();
      await db`CREATE TABLE auth.group_groups_v2(parent_group_id uuid,child_group_id uuid,PRIMARY KEY(parent_group_id,child_group_id))`.simple();
      await db`CREATE TABLE auth.user_groups_v2(user_id uuid,group_id uuid)`.simple();
      await db`INSERT INTO auth.groups VALUES(${id(1)}::uuid,'local'),(${id(2)}::uuid,'local')`;
      await db`INSERT INTO auth.group_groups_v2 VALUES(${id(1)}::uuid,${id(2)}::uuid),(${id(2)}::uuid,${id(1)}::uuid)`;
      await expect(migrateCoreGroupClosure(db)).rejects.toMatchObject({ constraint: "core_group_closure_acyclic" });
      expect((await db`SELECT to_regclass('auth.core_group_closure') AS relation`)[0]?.relation).toBeNull();
      expect(await db`SELECT * FROM auth.group_groups_v2`).toHaveLength(2);
      await db`DELETE FROM auth.group_groups_v2 WHERE parent_group_id=${id(2)}::uuid`;
      await migrateCoreGroupClosure(db);
      await migrateCoreGroupClosure(db);
      expect(await db`SELECT * FROM auth.core_group_closure`).toHaveLength(3);
      // Old application SQL has no closure maintenance; the DB still covers it.
      await db`DELETE FROM auth.group_groups_v2`;
      expect(await db`SELECT * FROM auth.core_group_closure`).toHaveLength(2);
    } finally {
      await db.close();
      await legacy.drop();
    }
  });
});
