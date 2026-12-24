import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { migrateGroupLabels } from "../../../../../apps/cloud/services/core/src/migrate/core/group-labels";
import { databaseSuite, useFreshDatabase } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import * as localGroups from "./local-groups";

const a = "11111111-1111-4111-8111-111111111111";
const b = "22222222-2222-4222-8222-222222222222";

databaseSuite()("local group nesting transactions", () => {
  let database: Awaited<ReturnType<typeof useFreshDatabase>>;
  beforeAll(async () => {
    database = await useFreshDatabase("local_group_cycles");
    await sql`CREATE SCHEMA auth`.simple();
    await sql`CREATE TABLE auth.groups (
      id uuid PRIMARY KEY, provider text NOT NULL, name text NOT NULL, description text, gid_number integer
    )`.simple();
    await migrateGroupLabels();
    await sql`CREATE TABLE auth.personal_groups (group_id uuid PRIMARY KEY REFERENCES auth.groups(id))`.simple();
    await sql`CREATE TABLE auth.group_groups_v2 (
      parent_group_id uuid REFERENCES auth.groups(id), child_group_id uuid REFERENCES auth.groups(id),
      PRIMARY KEY (parent_group_id, child_group_id)
    )`.simple();
    await sql`INSERT INTO auth.groups(id,provider,name) VALUES(${a}::uuid,'local','A'),(${b}::uuid,'local','B')`;
  });
  beforeEach(async () => {
    await sql`DELETE FROM auth.group_groups_v2`;
  });
  afterAll(async () => {
    await database?.drop();
  });

  test("opposite edges cannot both commit when the first edge is still uncommitted", async () => {
    const admitted = Promise.withResolvers<number>();
    const release = Promise.withResolvers<void>();
    let finished = false;
    let second: ReturnType<typeof localGroups.addMember> | undefined;
    const first = sql.begin(async (db) => {
      expect(await localGroups.addMember({ id: a, group: b }, db)).toMatchObject({ ok: true });
      const [row] = await db<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      admitted.resolve(row!.pid);
      await release.promise;
    });
    void first.catch(admitted.reject);
    try {
      const holder = await admitted.promise;
      second = localGroups.addMember({ id: b, group: a }).finally(() => {
        finished = true;
      });
      // On main the second edit finishes successfully. With the guard it waits
      // on the first transaction; neither result depends on scheduler timing.
      let blocked = false;
      for (let attempt = 0; attempt < 100 && !finished; attempt++) {
        const [row] = await sql`SELECT pid FROM pg_stat_activity WHERE ${holder}=ANY(pg_blocking_pids(pid))`;
        if (row) {
          blocked = true;
          break;
        }
        await Bun.sleep(10);
      }
      expect(finished || blocked).toBe(true);
    } finally {
      release.resolve();
      await first;
    }
    expect(await second).toMatchObject({ ok: false, status: 400, error: "Local group nesting cannot create cycles" });
    expect(await sql`SELECT * FROM auth.group_groups_v2`).toHaveLength(1);
  });

  test("rolling back an admitted edge releases the guard and leaves no edge behind", async () => {
    const rollback = new Error("fixture rollback");
    await expect(
      sql.begin(async (db) => {
        expect(await localGroups.addMember({ id: a, group: b }, db)).toMatchObject({ ok: true });
        throw rollback;
      }),
    ).rejects.toBe(rollback);
    expect(await sql`SELECT * FROM auth.group_groups_v2`).toHaveLength(0);
    expect(await localGroups.addMember({ id: b, group: a })).toMatchObject({ ok: true });
    expect(await localGroups.addMember({ id: a, group: b })).toMatchObject({ ok: false, status: 400 });
  });

  test("a caller's frozen snapshot fails closed rather than checking stale edges", async () => {
    await sql.begin("ISOLATION LEVEL REPEATABLE READ", async (db) => {
      await db`SELECT * FROM auth.group_groups_v2`;
      expect(await localGroups.addMember({ id: a, group: b })).toMatchObject({ ok: true });
      expect(await localGroups.addMember({ id: b, group: a }, db)).toMatchObject({ ok: false, status: 400 });
      // Rejection does not abort a caller's surrounding transaction.
      expect(await db`SELECT 1`).toHaveLength(1);
    });
    expect(await sql`SELECT * FROM auth.group_groups_v2`).toHaveLength(1);
  });
});
