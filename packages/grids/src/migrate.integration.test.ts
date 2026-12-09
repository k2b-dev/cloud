import { expect } from "bun:test";
import { SQL } from "bun";
import { createMigratedDatabase, testFor } from "../../../scripts/fixtures/test-infra";
import { migrate } from "./migrate";

const dbTest = testFor("database");

// Grids creates only its own tables. What the old Grids left in an installation stays as it is until a later release
// removes it, and a second run changes nothing.
dbTest("the migration keeps to the Grids tables and leaves the old Grids' tables alone, also when it runs again", async () => {
  const database = await createMigratedDatabase("grids_migrate");
  const db = new SQL(database.url);
  try {
    await db`CREATE TABLE IF NOT EXISTS grids.bases (id uuid PRIMARY KEY, name text NOT NULL)`.simple();
    await db`INSERT INTO grids.bases (id, name) VALUES ('00000000-0000-4000-8000-0000000000a1', 'Alte Base')`;
    await migrate(db);
    await migrate(db);
    const tables = await db<{ name: string }[]>`
      SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'grids' ORDER BY table_name`;
    const names = tables.map((table) => table.name);
    expect(names).toContain("v2_bases");
    expect(names.filter((name) => !name.startsWith("v2_"))).toEqual(["bases"]);
    expect([...(await db`SELECT name FROM grids.bases`)]).toEqual([{ name: "Alte Base" }]);
  } finally {
    await db.close();
    await database.drop();
  }
});
