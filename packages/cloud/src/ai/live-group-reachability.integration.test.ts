import { afterAll, beforeAll, expect, test } from "bun:test";
import { migrate as migrateAuth } from "../../../../apps/cloud/services/core/src/migrate/core/auth";
import { migrate as migrateEvents } from "../../../../apps/cloud/services/core/src/migrate/core/events";
import { migrate as migrateSettings } from "../../../../apps/cloud/services/core/src/migrate/core/settings";
import { suiteFor, useFreshDatabase } from "../../../../scripts/fixtures/test-infra";
import { sql } from "../runtime/clients";
import { migrateCloudAi } from "./migrate";

const id = (kind: number, n: number) => `${kind.toString(16).padStart(8, "0")}-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const member = id(1, 0),
  owner = id(1, 1);
// The foreign keys through which deleting a group removes its memberships and edges, in the order of the migration.
const groupCascades = ["user_groups_v2_group_id_fkey", "group_groups_v2_parent_group_id_fkey", "group_groups_v2_child_group_id_fkey"];
const rollback = new Error("roll back the deleted group");
type Plan = { "Node Type": string; "Actual Rows": number; Plans?: Plan[] };
const nodes = (plan: Plan): Plan[] => [plan, ...(plan.Plans ?? []).flatMap(nodes)];

suiteFor("database", "valkey")("AI live group reachability", () => {
  let database: Awaited<ReturnType<typeof useFreshDatabase>>;
  beforeAll(async () => {
    database = await useFreshDatabase("ai_live_groups");
    for (const migrate of [migrateAuth, migrateEvents, migrateSettings]) await migrate();
    await migrateCloudAi();
    await sql`INSERT INTO auth.users(id,uid,provider,profile) VALUES
      (${member}::uuid,'live-graph-member','local','user'),(${owner}::uuid,'live-graph-owner','local','user')`;
  }, 60_000);
  afterAll(async () => {
    await sql.close();
    await database?.drop();
  });

  const graph = async (depth: number, kind: number) => {
    const groups = [id(kind, 0)];
    const edges: { parent_group_id: string; child_group_id: string }[] = [];
    let parents = [groups[0]!];
    for (let level = 1; level <= depth; level++) {
      const children = Array.from({ length: level === depth ? 1 : 2 }, () => {
        const group = id(kind, groups.length);
        groups.push(group);
        return group;
      });
      for (const parent of parents) for (const child of children) edges.push({ parent_group_id: parent, child_group_id: child });
      parents = children;
    }
    await sql`INSERT INTO auth.groups ${sql(groups.map((group) => ({ id: group, cn: `local:${group}`, name: group, provider: "local" })))}`;
    // Fixture loading is not the measured mutation. Avoid enumerating every intermediate graph on main.
    await sql.begin(async (tx) => {
      await tx`ALTER TABLE auth.group_groups_v2 DISABLE TRIGGER ai_live_project_group_group_added`;
      await tx`INSERT INTO auth.group_groups_v2 ${sql(edges)}`;
      await tx`ALTER TABLE auth.group_groups_v2 ENABLE TRIGGER ai_live_project_group_group_added`;
    });
    return { groups, edges, root: groups[0]!, leaf: groups.at(-1)! };
  };
  const project = async (kind: number, groups: string[]) => {
    const projectId = id(kind, 0),
      shortId = `GRAPH${kind}`;
    await sql`INSERT INTO ai.projects(id,short_id,name) VALUES(${projectId}::uuid,${shortId},'Graph fixture')`;
    // Install a root grant without timing that separate write's recipient projection.
    await sql.begin(async (tx) => {
      await tx`ALTER TABLE ai.project_access DISABLE TRIGGER ai_live_project_access_added`;
      for (const [n, group] of groups.entries()) {
        const access = id(kind, n + 1);
        await tx`INSERT INTO auth.access(id,group_id,permission) VALUES(${access}::uuid,${group}::uuid,'read')`;
        await tx`INSERT INTO ai.project_access(project_id,access_id,short_id) VALUES(${projectId}::uuid,${access}::uuid,${`GRANT${n}`})`;
      }
      await tx`ALTER TABLE ai.project_access ENABLE TRIGGER ai_live_project_access_added`;
    });
    return { id: projectId, shortId };
  };
  const clear = () => sql`DELETE FROM events.outbox`;
  const recipients = async (db = sql) => {
    const rows = await db<{ project: string; user: string; count: number }[]>`SELECT payload->'d'->>'projectId' AS project,
      substr(ordering_key,3) AS "user", count(*)::int AS count FROM events.outbox
      WHERE kind='live' AND app_id='core' AND payload->'d'->>'type'='ai.invalidated'
      GROUP BY 1,2 ORDER BY 1,2`;
    return rows;
  };
  // PostgreSQL fires the cascades of one delete in the order of their trigger names, compared as text.
  const cascadesInFiringOrder = (db: typeof sql) => db<{ trigger: string; foreignKey: string }[]>`
    SELECT t.tgname AS trigger, c.conname AS "foreignKey" FROM pg_trigger t JOIN pg_constraint c ON c.oid=t.tgconstraint
    WHERE t.tgrelid='auth.groups'::regclass AND t.tgisinternal AND t.tgtype & 8 <> 0 -- 8: fires on DELETE
      AND c.conrelid IN ('auth.user_groups_v2'::regclass,'auth.group_groups_v2'::regclass)
    ORDER BY t.tgname`;
  // The names PostgreSQL gives end in a growing number, so their order depends on the age of the server. Fixed names do not.
  const orderCascades = async (db: typeof sql, foreignKeys: string[]) => {
    for (const { trigger, foreignKey } of await cascadesInFiringOrder(db))
      await db`ALTER TRIGGER ${db(trigger)} ON auth.groups RENAME TO ${db(`cascade_${foreignKeys.indexOf(foreignKey)}`)}`;
    expect((await cascadesInFiringOrder(db)).map((cascade) => cascade.foreignKey)).toEqual(foreignKeys);
  };
  // EXPLAIN the SELECT from the installed function, so the guard checks the production traversal rather than a copy.
  const traversalRows = async (functionName: string, marker: string, parameter: string, value: string) => {
    const [body] = await sql<{ source: string }[]>`SELECT prosrc AS source FROM pg_proc WHERE oid=${functionName}::regprocedure`;
    if (!body) throw new Error("Missing live function");
    const start = body.source.indexOf(marker),
      end = body.source.indexOf("LOOP", start);
    if (start < 0 || end < 0) throw new Error("Missing live traversal");
    const select = body.source.slice(start, end).replaceAll(parameter, "$1::uuid");
    return sql.begin(async (tx) => {
      await tx`SET LOCAL statement_timeout = '5s'`;
      const [row] = await tx.unsafe<{ "QUERY PLAN": { Plan: Plan }[] }[]>(`EXPLAIN (ANALYZE, FORMAT JSON) ${select}`, [value]);
      const recursive = row && nodes(row["QUERY PLAN"][0]!.Plan).find((n) => n["Node Type"] === "Recursive Union");
      if (!recursive) throw new Error("Missing recursive plan");
      return recursive["Actual Rows"];
    });
  };

  for (const depth of [8, 12, 16])
    test(`depth ${depth} diamonds visit each group once in both halves of a membership write`, async () => {
      const g = await graph(depth, 10 + depth),
        p = await project(100 + depth, [g.root]);
      await clear();
      const result: { depth: number; groups: number; ms?: number; timeout?: boolean; ancestors?: number; descendants?: number } = {
        depth,
        groups: g.groups.length,
      };
      try {
        await sql.begin(async (tx) => {
          await tx`SET LOCAL statement_timeout = '5s'`;
          const start = performance.now();
          await tx`INSERT INTO auth.user_groups_v2(user_id,group_id) VALUES(${member}::uuid,${g.leaf}::uuid)`;
          result.ms = performance.now() - start;
        });
      } catch (error) {
        if (typeof error === "object" && error !== null && "errno" in error && error.errno === "57014") result.timeout = true;
        else throw error;
      }
      try {
        result.ancestors = await traversalRows("ai.live_project_group_membership_changed()", "WITH RECURSIVE", "changed_group", g.leaf);
        result.descendants = await traversalRows("ai.enqueue_live_for_project(uuid,text[])", "WITH RECURSIVE", "p_project_id", p.id);
      } catch (error) {
        if (typeof error === "object" && error !== null && "errno" in error && error.errno === "57014") result.timeout = true;
        else throw error;
      }
      console.info("AI_GROUP_REACHABILITY", JSON.stringify(result));
      expect(result.timeout).not.toBe(true);
      expect(result.ancestors).toBe(g.groups.length);
      expect(result.descendants).toBe(g.groups.length);
      expect(await recipients()).toEqual([{ project: p.shortId, user: member, count: 1 }]);
    });

  test("diamonds, multiple parents, legacy cycles and deletes preserve each project audience", async () => {
    const g = await graph(3, 30),
      rootProject = await project(200, [g.root, g.groups[1]!]);
    const parent = id(31, 0);
    await sql`INSERT INTO auth.groups(id,cn,name,provider) VALUES(${parent}::uuid,'local:other-parent','Other parent','local')`;
    await sql`INSERT INTO auth.group_groups_v2(parent_group_id,child_group_id) VALUES(${parent}::uuid,${g.leaf}::uuid)`;
    const otherProject = await project(201, [parent]);
    const [access] = await sql<{ id: string }[]>`INSERT INTO auth.access(user_id,permission) VALUES(${owner}::uuid,'read') RETURNING id`;
    await sql`INSERT INTO ai.project_access(project_id,access_id,short_id) VALUES(${rootProject.id}::uuid,${access!.id}::uuid,'OWNER1')`;
    const expected = [
      { project: rootProject.shortId, user: member, count: 1 },
      { project: rootProject.shortId, user: owner, count: 1 },
      { project: otherProject.shortId, user: member, count: 1 },
    ];
    await clear();
    await sql`INSERT INTO auth.user_groups_v2(user_id,group_id) VALUES(${member}::uuid,${g.leaf}::uuid)`;
    expect(await recipients()).toEqual(expected);
    await clear();
    await sql`DELETE FROM auth.user_groups_v2 WHERE user_id=${member}::uuid AND group_id=${g.leaf}::uuid`;
    expect(await recipients()).toEqual(expected); // BEFORE DELETE still informs the departing member.
    await sql`INSERT INTO auth.user_groups_v2(user_id,group_id) VALUES(${member}::uuid,${g.leaf}::uuid)`;
    await clear();
    // Direct SQL can contain legacy cycles even though the application rejects new cycles.
    await sql.begin(async (tx) => {
      await tx`SET LOCAL statement_timeout='5s'`;
      await tx`INSERT INTO auth.group_groups_v2(parent_group_id,child_group_id) VALUES(${g.leaf}::uuid,${g.root}::uuid)`;
    });
    expect(await recipients()).toEqual(expected);
    await clear();
    await sql`DELETE FROM auth.group_groups_v2 WHERE parent_group_id=${g.leaf}::uuid AND child_group_id=${g.root}::uuid`;
    expect(await recipients()).toEqual(expected);
    await clear();
    await sql`DELETE FROM auth.group_groups_v2 WHERE parent_group_id=${parent}::uuid AND child_group_id=${g.leaf}::uuid`;
    expect(await recipients()).toEqual([{ project: otherProject.shortId, user: member, count: 1 }]);
    await clear();
    // How often each person is told depends on the order of the cascades; who is told must not.
    for (const foreignKeys of [groupCascades, groupCascades.toReversed()]) {
      const deletion = sql.begin(async (tx) => {
        await orderCascades(tx, foreignKeys);
        await tx`DELETE FROM auth.groups WHERE id=${g.leaf}::uuid`;
        expect((await recipients(tx)).map(({ project, user }) => ({ project, user }))).toEqual([
          { project: rootProject.shortId, user: member },
          { project: rootProject.shortId, user: owner },
        ]);
        throw rollback; // The next order starts from the same groups.
      });
      await deletion.catch((error: unknown) => {
        if (error !== rollback) throw error;
      });
    }
  });

  test("rerunning the migration replaces an existing function body without changing its signature", async () => {
    await sql`CREATE OR REPLACE FUNCTION ai.live_project_group_membership_changed() RETURNS trigger AS $$
      BEGIN RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END; END $$ LANGUAGE plpgsql`;
    await migrateCloudAi();
    const g = await graph(3, 40),
      p = await project(240, [g.root]);
    await clear();
    await sql`INSERT INTO auth.user_groups_v2(user_id,group_id) VALUES(${owner}::uuid,${g.leaf}::uuid)`;
    expect(await recipients()).toEqual([{ project: p.shortId, user: owner, count: 1 }]);
    expect(await traversalRows("ai.live_project_group_membership_changed()", "WITH RECURSIVE", "changed_group", g.leaf)).toBe(
      g.groups.length,
    );
  }, 30_000);
});
