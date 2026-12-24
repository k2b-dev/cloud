import { afterAll, beforeAll, expect, test } from "bun:test";
import { migrate as migrateAuth } from "../../../../../apps/cloud/services/core/src/migrate/core/auth";
import { migrate as migrateEvents } from "../../../../../apps/cloud/services/core/src/migrate/core/events";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { suiteFor, useFreshDatabase } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import { type AccessDb, type AccessUser, listUsersWithAccess } from "./access";

const id = (kind: number, n: number) => `${kind.toString(16).padStart(8, "0")}-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
type Plan = { "Node Type": string; "Actual Rows": number; Plans?: Plan[] };
const nodes = (plan: Plan): Plan[] => [plan, ...(plan.Plans ?? []).flatMap(nodes)];

// Decorate the real SQL tag: EXPLAIN the actual reader statement with its original
// parameters and fragments. No copied query or additional production export.
const explainPicker = async (db: AccessDb, accessIds: string[]) => {
  let plan: { Plan: Plan; "Execution Time": number } | undefined;
  const explained = new Proxy(db, {
    apply(target, _receiver, args: unknown[]) {
      if (!Array.isArray(args[0])) throw new Error("Expected SQL template");
      const strings = args[0].map((piece: unknown) => {
        if (typeof piece !== "string") throw new Error("Expected SQL text");
        return piece;
      });
      const template = Object.defineProperty(Object.assign(strings, { raw: [...strings] }), "raw", { enumerable: false });
      if (!strings[0]?.includes("WITH RECURSIVE")) return target(template, ...args.slice(1));
      strings[0] = `EXPLAIN (ANALYZE, FORMAT JSON) ${strings[0]}`;
      template.raw[0] = strings[0];
      return target<{ "QUERY PLAN": { Plan: Plan; "Execution Time": number }[] }[]>(template, ...args.slice(1)).then((rows) => {
        plan = rows[0]?.["QUERY PLAN"][0];
        return [];
      });
    },
  });
  await listUsersWithAccess({ accessIds, db: explained, limit: 20 });
  if (!plan) throw new Error("Missing picker plan");
  return plan;
};

suiteFor("database", "valkey")("recipient picker reachability", () => {
  let database: Awaited<ReturnType<typeof useFreshDatabase>>;
  beforeAll(async () => {
    database = await useFreshDatabase("access_picker_graph");
    await migrateAuth();
    await migrateEvents();
  }, 30_000);
  afterAll(async () => {
    await sql.close();
    await database?.drop();
  });

  const graph = async (depth: number, kind: number, rootName: string) => {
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
    await sql`INSERT INTO auth.groups ${sql(groups.map((group, n) => ({ id: group, cn: `local:${group}`, name: n === 0 ? rootName : `Hidden child ${kind}-${n}`, provider: "local" })))}`;
    await sql`INSERT INTO auth.group_groups_v2 ${sql(edges)}`;
    return { root: groups[0]!, leaf: groups.at(-1)!, groups };
  };

  test("a bounded depth-16 diamond visits each reachable group once and keeps one statement", async () => {
    const g = await graph(16, 50, "Deep root");
    const unused = Array.from({ length: 1_000 - g.groups.length }, (_, n) => id(51, n));
    await sql`INSERT INTO auth.groups ${sql(unused.map((group) => ({ id: group, cn: `local:${group}`, name: `Unused ${group}`, provider: "local" })))}`;
    const users = Array.from({ length: 300 }, (_, n) => id(40, n));
    await sql`INSERT INTO auth.users ${sql(users.map((user, n) => ({ id: user, uid: `picker-${n}`, display_name: `Person ${n}`, provider: "local", profile: "user" })))}`;
    let seed = 0x50332026;
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
    const memberships: { user_id: string; group_id: string }[] = [];
    for (const user of users) {
      const direct = new Set([g.leaf]);
      while (direct.size < 10) direct.add(unused[Math.floor(random() * unused.length)]!);
      for (const group of direct) memberships.push({ user_id: user, group_id: group });
    }
    await sql`INSERT INTO auth.user_groups_v2 ${sql(memberships)}`;
    const accessId = id(52, 0);
    await sql`INSERT INTO auth.access(id,group_id,permission) VALUES(${accessId}::uuid,${g.root}::uuid,'write')`;
    for (const table of ["groups", "group_groups_v2", "user_groups_v2", "users"]) await sql.unsafe(`ANALYZE auth.${table}`);
    const plan = await sql.begin(async (tx) => {
      await tx`SET LOCAL statement_timeout='5s'`;
      return explainPicker(tx, [accessId]);
    });
    const recursive = nodes(plan.Plan).find((node) => node["Node Type"] === "Recursive Union");
    console.info(
      "RECIPIENT_PICKER_PLAN",
      JSON.stringify({ depth: 16, groups: g.groups.length, rows: recursive?.["Actual Rows"], executionMs: plan["Execution Time"] }),
    );
    expect(recursive?.["Actual Rows"]).toBe(g.groups.length);
    const meter = await meterSql();
    try {
      const statements = await meter.during(async () => {
        const rows = await listUsersWithAccess({ accessIds: [accessId], limit: 20 });
        expect(rows).toHaveLength(20);
        expect(rows.every((row) => row.permission === "write" && row.source.type === "group" && row.source.groupName === "Deep root")).toBe(
          true,
        );
      });
      expect(statements).toHaveLength(1);
    } finally {
      await meter.close();
    }
  }, 15_000);

  test("root labels, permission ranks, name order, exact matches and ID paging agree on diamonds", async () => {
    const rootName = "Team%_\\ North",
      g = await graph(3, 60, rootName);
    const fallback = id(61, 0),
      repeated = id(61, 1),
      service = id(62, 0);
    await sql`INSERT INTO auth.groups(id,cn,name,provider) VALUES(${fallback}::uuid,'fallback-root','','local'),(${repeated}::uuid,'repeated-root','Team Team','local')`;
    const people = Array.from({ length: 6 }, (_, n) => id(63, n));
    const names = ["Zulu", "Needle", "AA needle", "", "Echo", "Outside"];
    const uids = ["needle", "person-one", "person-two", "Beta", "guest", "outside"];
    await sql`INSERT INTO auth.users ${sql(people.map((person, n) => ({ id: person, uid: uids[n]!, display_name: names[n]!, provider: "local", profile: n === 4 ? "guest" : "user" })))}`;
    await sql`INSERT INTO auth.service_accounts(id,name,kind) VALUES(${service}::uuid,'Picker service','standalone')`;
    await sql`INSERT INTO auth.user_groups_v2 ${sql(people.slice(0, 5).map((person, n) => ({ user_id: person, group_id: n === 3 ? g.root : g.leaf })))}`;
    await sql`INSERT INTO auth.user_groups_v2(user_id,group_id) VALUES(${people[1]!}::uuid,${fallback}::uuid),(${people[3]!}::uuid,${repeated}::uuid)`;
    const accessIds = Array.from({ length: 8 }, (_, n) => id(64, n));
    await sql`INSERT INTO auth.access(id,group_id,user_id,service_account_id,authenticated_only,permission) VALUES
      (${accessIds[0]!}::uuid,${g.root}::uuid,NULL,NULL,false,'write'),
      (${accessIds[1]!}::uuid,${g.root}::uuid,NULL,NULL,false,'read'),
      (${accessIds[2]!}::uuid,${fallback}::uuid,NULL,NULL,false,'admin'),
      (${accessIds[3]!}::uuid,NULL,${people[0]!}::uuid,NULL,false,'read'),
      (${accessIds[4]!}::uuid,NULL,NULL,NULL,false,'admin'),
      (${accessIds[5]!}::uuid,NULL,NULL,NULL,true,'admin'),
      (${accessIds[6]!}::uuid,NULL,NULL,${service}::uuid,false,'admin'),
      (${accessIds[7]!}::uuid,${repeated}::uuid,NULL,NULL,false,'read')`;
    const expected = [2, 3, 4, 1, 0].map((n) => ({
      id: people[n]!,
      uid: uids[n]!,
      displayName: n === 3 ? uids[n]! : names[n]!,
      avatarHash: null,
      permission: n === 1 ? ("admin" as const) : ("write" as const),
      source:
        n === 0
          ? { type: "direct" as const }
          : { type: "group" as const, groupId: n === 1 ? fallback : g.root, groupName: n === 1 ? "fallback-root" : rootName },
    }));
    expect(await listUsersWithAccess({ accessIds })).toEqual(expected);
    const ids = async (search: string) => (await listUsersWithAccess({ accessIds, search })).map((row) => row.id);
    expect(await ids("  NEEDLE  ")).toEqual([people[0]!, people[1]!, people[2]!]);
    expect(await ids(rootName.toUpperCase())).toEqual(expected.map((row) => row.id));
    expect(await ids("%_\\")).toEqual(expected.map((row) => row.id));
    expect(await ids("Hidden child")).toEqual([]);
    expect(await ids("fallback-root")).toEqual([people[1]!]);
    expect(await ids("Team Team")).toEqual([people[3]!]); // Repeated words inside one real label still match.
    expect(await listUsersWithAccess({ accessIds, minimumPermission: "admin" })).toEqual(expected.filter((row) => row.id === people[1]));
    expect(await listUsersWithAccess({ accessIds, userIds: [people[3]!, people[5]!] })).toEqual(
      expected.filter((row) => row.id === people[3]),
    );
    expect(await listUsersWithAccess({ accessIds, excludeUserIds: [people[2]!], profile: "user" })).toEqual(
      expected.filter((row) => row.id !== people[2] && row.id !== people[4]),
    );
    const paged: AccessUser[] = [];
    let afterId = "00000000-0000-0000-0000-000000000000";
    for (let page = 0; page < 4; page++) {
      const next = await listUsersWithAccess({ accessIds, afterId, limit: 2 });
      if (!next.length) break;
      paged.push(...next);
      afterId = next.at(-1)!.id;
    }
    expect(paged).toEqual([...expected].sort((a, b) => a.id.localeCompare(b.id)));
    expect(await sql.begin((tx) => listUsersWithAccess({ accessIds, db: tx }))).toEqual(expected);
    const accidental = await listUsersWithAccess({ accessIds: [accessIds[0]!], search: `${rootName} ${rootName}` });
    console.info("RECIPIENT_PICKER_REPEATED_LABEL", JSON.stringify(accidental.map((row) => row.id)));
    expect(accidental).toEqual([]); // Joining duplicate path labels is not a group label.
    expect(await listUsersWithAccess({ accessIds: [accessIds[0]!], search: "North Team" })).toEqual([]); // Check one label, not a boundary between different labels.
    // Imported legacy cycles must terminate and preserve the same granting root.
    await sql`INSERT INTO auth.group_groups_v2(parent_group_id,child_group_id) VALUES(${g.leaf}::uuid,${g.root}::uuid)`;
    expect(await listUsersWithAccess({ accessIds })).toEqual(expected);
  }, 15_000);

  test("equal group names and ranks choose the smaller root ID regardless of grant order", async () => {
    const lower = id(65, 0),
      higher = id(65, 1),
      person = id(66, 0),
      accessIds = [id(67, 0), id(67, 1)];
    await sql`INSERT INTO auth.groups(id,cn,name,provider) VALUES
      (${higher}::uuid,'tie-higher','Equal root','ipa'),(${lower}::uuid,'tie-lower','Equal root','local')`;
    await sql`INSERT INTO auth.users(id,uid,display_name,provider,profile) VALUES(${person}::uuid,'tie-person','Tie person','ipa','user')`;
    await sql`INSERT INTO auth.user_groups_v2(user_id,group_id) VALUES(${person}::uuid,${higher}::uuid),(${person}::uuid,${lower}::uuid)`;
    await sql`INSERT INTO auth.access(id,group_id,permission) VALUES(${accessIds[0]!}::uuid,${higher}::uuid,'write'),(${accessIds[1]!}::uuid,${lower}::uuid,'write')`;
    const expected: AccessUser[] = [
      {
        id: person,
        uid: "tie-person",
        displayName: "Tie person",
        avatarHash: null,
        permission: "write",
        source: { type: "group", groupId: lower, groupName: "Equal root" },
      },
    ];
    expect(await listUsersWithAccess({ accessIds })).toEqual(expected);
    expect(await listUsersWithAccess({ accessIds: [...accessIds].reverse() })).toEqual(expected);
    expect(await listUsersWithAccess({ accessIds, search: "Equal root Equal root" })).toEqual([]);
    await sql`UPDATE auth.access SET permission='admin' WHERE id=${accessIds[0]!}::uuid`;
    expect(await listUsersWithAccess({ accessIds })).toEqual([
      { ...expected[0]!, permission: "admin", source: { type: "group", groupId: higher, groupName: "Equal root" } },
    ]);
  });
});
