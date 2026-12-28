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
    expect(own).toHaveLength(3);
    await migrate();
    expect(await tables()).toEqual(own);
    await sql`DROP SCHEMA files CASCADE`;
    await sql`CREATE SCHEMA files`;
    await migrate();
    expect(await tables()).toEqual(own);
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
      expect(await tables()).toHaveLength(3);
    });
  }
});
