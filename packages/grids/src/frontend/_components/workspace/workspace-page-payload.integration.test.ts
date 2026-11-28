import { afterAll, beforeAll, describe, expect } from "bun:test";
import { sql } from "@k2b/cloud";
import { testInfra } from "../../../../../../scripts/fixtures/test-infra";
import { postgresTest, testShortId, testUuid } from "../../../integration-test-utils";
import { migrate } from "../../../migrate";
import { deleteTestWorkflowScope, insertTestWorkflow } from "../../../service/workflow-test-fixture";
import { projectPublicWorkspaceState } from "./workspace-public-state";
import { loadGridsWorkspaceState } from "./workspace-state";

// What a page of a base sends to the browser (page audit, 27.11.): a table page sent the fields of every table of the
// base; now it sends its own table's, the tables its links reach and those of the sidebar's forms.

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
// again (27.11.), so the metered test runs last in this file.
describe("what a page of a base sends", () => {
  postgresTest("a table page sends the fields of its own table, not of a table it does not link to", async () => {
    const load = async (edit: boolean) => {
      const href = `http://cloud.test/app/grids/${fixture.basePublicId}/table/${fixture.tasksPublicId}${edit ? "?edit=true" : ""}`;
      const state = await loadGridsWorkspaceState(
        {
          user: { id: fixture.userId, memberofGroupIds: [] },
          baseShortId: fixture.basePublicId,
          href,
          activeTableSlug: fixture.tasksPublicId,
        },
        { liveCursor: async () => null },
      );
      if (state.kind !== "ok") throw new Error(`expected a table page, got ${state.kind}`);
      return projectPublicWorkspaceState(state);
    };
    const page = await load(false);
    expect(Object.keys(page.catalog.fieldsByTable)).toEqual([fixture.tasksPublicId]);
    const editing = await load(true);
    console.info(
      `grids table page: ${JSON.stringify(page).length} bytes; in edit mode with every table's fields: ${JSON.stringify(editing).length} bytes`,
    );
    expect(Object.keys(editing.catalog.fieldsByTable)).toHaveLength(2);
  });
});
