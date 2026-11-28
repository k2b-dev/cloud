import { afterAll, beforeAll, describe, expect } from "bun:test";
import { sql } from "@k2b/cloud";
import { meterSql, type SqlMeter } from "../../../../../../scripts/fixtures/sql-meter";
import { testInfra } from "../../../../../../scripts/fixtures/test-infra";
import { postgresTest, testShortId, testUuid } from "../../../integration-test-utils";
import { migrate } from "../../../migrate";
import { deleteTestWorkflowScope, insertTestWorkflow } from "../../../service/workflow-test-fixture";
import { loadGridsWorkspaceState } from "./workspace-state";

// What a page of a base costs the database (page audit, 27.11.): the base's home and a table, measured with sql-meter.
// The person's grants are read once per page part that needs them, not once per question; the table's workflow
// launchers come in one read for the base, so another workflow costs nothing more.

const fixture = {
  userId: testUuid(),
  accessId: "",
  baseId: testUuid(),
  basePublicId: testShortId(),
  tasksId: testUuid(),
  tasksPublicId: testShortId(),
  customersId: testUuid(),
  // the same base once more, with five workflows instead of two
  busyId: testUuid(),
  busyPublicId: testShortId(),
  busyTasksId: testUuid(),
  busyTasksPublicId: testShortId(),
  busyAccessId: "",
};

/** The statements one load of a page sends through `meter`, the grant reads among them, and the route it loaded. */
const measure = async (meter: SqlMeter, activeTableSlug: string | null, basePublicId = fixture.basePublicId) => {
  const kinds: string[] = [];
  const statements = await meter.during(async () => {
    const state = await loadGridsWorkspaceState(
      {
        user: { id: fixture.userId, memberofGroupIds: [] },
        baseShortId: basePublicId,
        href: `http://cloud.test/app/grids/${basePublicId}${activeTableSlug ? `/table/${activeTableSlug}` : ""}`,
        activeTableSlug,
      },
      { liveCursor: async () => null },
    );
    kinds.push(state.kind === "ok" ? state.route.kind : state.kind);
  });
  return {
    route: kinds[0],
    statements: statements.length,
    grantReads: statements.filter((text) => text.includes("AS resource_type")).length,
  };
};

beforeAll(async () => {
  if (!testInfra.database) return;
  await migrate();
  await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name, given_name, sn)
    VALUES (${fixture.userId}::uuid, ${fixture.userId}, 'local', 'user', 'Mira Solberg', 'Mira', 'Solberg')`;
  await sql`INSERT INTO grids.bases (id, short_id, name) VALUES (${fixture.baseId}::uuid, ${fixture.basePublicId}, 'Werkstatt')`;
  await sql`INSERT INTO grids.tables (id, short_id, base_id, name, position) VALUES
    (${fixture.tasksId}::uuid, ${fixture.tasksPublicId}, ${fixture.baseId}::uuid, 'Aufträge', 0),
    (${fixture.customersId}::uuid, ${testShortId()}, ${fixture.baseId}::uuid, 'Kunden', 1)`;
  await sql`INSERT INTO grids.fields (id, short_id, table_id, name, type, config, position, presentable)
    VALUES (${testUuid()}::uuid, ${testShortId()}, ${fixture.tasksId}::uuid, 'Titel', 'text', '{}'::jsonb, 0, TRUE)`;
  // a table the open one does not link to: forty fields the table page has no use for
  for (let position = 0; position < 40; position += 1)
    await sql`INSERT INTO grids.fields (id, short_id, table_id, name, type, config, position)
      VALUES (${testUuid()}::uuid, ${testShortId()}, ${fixture.customersId}::uuid, ${`Feld ${position + 1}`}, 'text', '{}'::jsonb, ${position})`;
  const [access] = await sql<{ id: string }[]>`
    INSERT INTO auth.access (user_id, permission) VALUES (${fixture.userId}::uuid, 'write'::auth.permission_level) RETURNING id::text AS id`;
  fixture.accessId = access!.id;
  await sql`INSERT INTO grids.base_access (base_id, access_id) VALUES (${fixture.baseId}::uuid, ${fixture.accessId}::uuid)`;
  for (const name of ["Rechnung stellen", "Erinnerung"])
    await insertTestWorkflow({ baseId: fixture.baseId, name, shortId: testShortId(), enabled: true });
  await sql`INSERT INTO grids.bases (id, short_id, name) VALUES (${fixture.busyId}::uuid, ${fixture.busyPublicId}, 'Lager')`;
  await sql`INSERT INTO grids.tables (id, short_id, base_id, name, position) VALUES
    (${fixture.busyTasksId}::uuid, ${fixture.busyTasksPublicId}, ${fixture.busyId}::uuid, 'Aufträge', 0),
    (${testUuid()}::uuid, ${testShortId()}, ${fixture.busyId}::uuid, 'Kunden', 1)`;
  await sql`INSERT INTO grids.fields (id, short_id, table_id, name, type, config, position, presentable)
    VALUES (${testUuid()}::uuid, ${testShortId()}, ${fixture.busyTasksId}::uuid, 'Titel', 'text', '{}'::jsonb, 0, TRUE)`;
  const [busyAccess] = await sql<{ id: string }[]>`
    INSERT INTO auth.access (user_id, permission) VALUES (${fixture.userId}::uuid, 'write'::auth.permission_level) RETURNING id::text AS id`;
  fixture.busyAccessId = busyAccess!.id;
  await sql`INSERT INTO grids.base_access (base_id, access_id) VALUES (${fixture.busyId}::uuid, ${fixture.busyAccessId}::uuid)`;
  for (const name of ["Rechnung stellen", "Erinnerung", "Mahnung", "Bestellung", "Inventur"])
    await insertTestWorkflow({ baseId: fixture.busyId, name, shortId: testShortId(), enabled: true });
});

afterAll(async () => {
  if (!testInfra.database) return;
  await deleteTestWorkflowScope(fixture.baseId);
  await deleteTestWorkflowScope(fixture.busyId);
  await sql`DELETE FROM grids.bases WHERE id = ${fixture.busyId}::uuid`;
  await sql`DELETE FROM auth.access WHERE id = ${fixture.busyAccessId}::uuid`;
  await sql`DELETE FROM grids.audit_log WHERE base_id = ${fixture.baseId}::uuid`;
  await sql`DELETE FROM grids.bases WHERE id = ${fixture.baseId}::uuid`;
  await sql`DELETE FROM auth.access WHERE id = ${fixture.accessId}::uuid`;
  await sql`DELETE FROM auth.users WHERE id = ${fixture.userId}::uuid`;
});

// sql-meter rebinds the process's database handle; after `close()` later tests of the same process could not connect
// again (27.11.), and a page loaded earlier fills caches the budget would miss: this file holds the metered test alone.
describe("what a page of a base costs", () => {
  postgresTest("the home and a table read the grants twice and pin their statements; more workflows cost a table nothing", async () => {
    // one meter for the three loads: it rebinds the database handle once and gives it back once
    const meter = await meterSql();
    try {
      // a first load fills the process's caches (settings, lookup metadata): the budget is the cost of every later load
      await measure(meter, null);
      await measure(meter, fixture.tasksPublicId);
      const home = await measure(meter, null);
      const table = await measure(meter, fixture.tasksPublicId);
      const busy = await measure(meter, fixture.busyTasksPublicId, fixture.busyPublicId);
      console.info(`grids base home: ${home.statements} statements; table: ${table.statements} statements`);
      // the grants twice: the catalog reads them, and the page's parts share one read (`userForOneLoad`)
      expect(home).toMatchObject({ route: "overview", grantReads: 2, statements: HOME_STATEMENTS });
      expect(table).toMatchObject({ route: "records", grantReads: 2, statements: TABLE_STATEMENTS });
      // five workflows instead of two: their launchers come in one read for the base, not one per workflow
      expect(busy.statements).toBe(table.statements);
    } finally {
      await meter.close();
    }
  });
});

/** The budgets, measured on 27.11. after the grants were read once per load and the launchers once per base. */
const HOME_STATEMENTS = 10;
const TABLE_STATEMENTS = 15;
