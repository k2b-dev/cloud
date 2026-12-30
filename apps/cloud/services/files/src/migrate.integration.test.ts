import { afterAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { migrate } from "./migrate";

const database = testInfra.database ? await useMigratedDatabase("files_migrate") : undefined;
afterAll(() => database?.drop());

const tables = async () =>
  (
    await sql<{ name: string }[]>`
      SELECT table_name || '.' || string_agg(column_name, ',' ORDER BY ordinal_position) AS name
      FROM information_schema.columns WHERE table_schema = 'files' GROUP BY table_name ORDER BY table_name`
  ).map((row) => row.name);

suiteFor("database")("The database schema of Files", () => {
  test("runs again on its own schema, and in an empty one that somebody prepared", async () => {
    const own = await tables();
    expect(own).toHaveLength(6);
    await migrate();
    expect(await tables()).toEqual(own);
    await sql`DROP SCHEMA files CASCADE`;
    await sql`CREATE SCHEMA files`;
    await migrate();
    expect(await tables()).toEqual(own);
  });

  test("gives storages from before there were folders their top folder", async () => {
    const id = crypto.randomUUID();
    await sql`ALTER TABLE files.storages DISABLE TRIGGER create_top_folder`;
    await sql`INSERT INTO files.storages (id, name) VALUES (${id}::uuid, 'From before')`;
    await sql`ALTER TABLE files.storages ENABLE TRIGGER create_top_folder`;
    expect(await sql`SELECT 1 FROM files.entries WHERE id = ${id}::uuid`).toHaveLength(0);
    await migrate();
    await migrate();
    expect([...(await sql`SELECT id, storage_id, parent_id, name, version_id FROM files.entries WHERE storage_id = ${id}::uuid`)]).toEqual([
      { id, storage_id: id, parent_id: null, name: null, version_id: null },
    ]);
    await sql`DELETE FROM files.storages`;
    await sql`DELETE FROM files.entries`;
  });

  test("gives storages from before there were icons the usual one, and writes no row for it", async () => {
    const id = crypto.randomUUID();
    await sql`ALTER TABLE files.storages DROP COLUMN icon, DROP COLUMN creator_id, DROP COLUMN creation_key`;
    await sql`INSERT INTO files.storages (id, name) VALUES (${id}::uuid, 'From before')`;
    const state = async () =>
      (
        await sql<{ file: string; row: string; name: string }[]>`
          SELECT pg_relation_filenode('files.storages')::text AS file, xmin::text || ' ' || ctid::text AS row, name
          FROM files.storages WHERE id = ${id}::uuid`
      )[0];
    const before = await state();
    await migrate();
    expect(await state()).toEqual(before!);
    expect([...(await sql`SELECT icon, creator_id, creation_key FROM files.storages WHERE id = ${id}::uuid`)]).toEqual([
      { icon: "folders", creator_id: null, creation_key: null },
    ]);
    await sql`DELETE FROM files.storages`;
    await sql`DELETE FROM files.entries`;
  });

  for (const [kind, table] of [
    ["a table of the same name", "storages"],
    ["the table that carries the sign of the new Files", "storage_access"],
    ["a table of another name", "documents"],
  ] as const) {
    test(`stops before it changes a schema of another application with ${kind}`, async () => {
      await sql`DROP SCHEMA IF EXISTS files CASCADE`;
      await sql`CREATE SCHEMA files`;
      await sql`CREATE TABLE ${sql(`files.${table}`)} (id int PRIMARY KEY, title text)`;
      await expect(migrate()).rejects.toThrow('The database schema "files" belongs to another application');
      expect(await tables()).toEqual([`${table}.id,title`]);
      expect(await sql`SELECT 1 FROM pg_proc WHERE pronamespace = 'files'::regnamespace`).toHaveLength(0);

      // What the message asks for is enough.
      await sql`DROP SCHEMA IF EXISTS my_files CASCADE`;
      await sql`ALTER SCHEMA files RENAME TO my_files`;
      await migrate();
      expect(await tables()).toHaveLength(6);
    });
  }
});
