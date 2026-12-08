import { createIndexes } from "@k2b/cloud/services/migration-ddl";
import type { SQL } from "bun";

/**
 * What the SQL console keeps per person and base: saved queries (at most 100) and the last 50 runs. Both belong to the
 * person, not to the base, so they live here and not in the base's file; deleting the base deletes them.
 */
export const defineSqlConsoleSchema = async (db: SQL): Promise<void> => {
  await db`
    CREATE TABLE IF NOT EXISTS grids.v2_sql_saved (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      base_id uuid NOT NULL REFERENCES grids.v2_bases(id) ON DELETE CASCADE,
      owner text NOT NULL,
      name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
      sql text NOT NULL CHECK (octet_length(sql) BETWEEN 1 AND 16384),
      rows integer CHECK (rows >= 0),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`.simple();
  await db`
    CREATE TABLE IF NOT EXISTS grids.v2_sql_runs (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      base_id uuid NOT NULL REFERENCES grids.v2_bases(id) ON DELETE CASCADE,
      owner text NOT NULL,
      sql text NOT NULL CHECK (octet_length(sql) BETWEEN 1 AND 16384),
      ran_at timestamptz NOT NULL DEFAULT now(),
      summary jsonb NOT NULL
    )`.simple();
  await createIndexes(db, "grids.v2_sql_saved", [{ name: "v2_sql_saved_owner", definition: "(base_id, owner, updated_at DESC, id)" }]);
  await createIndexes(db, "grids.v2_sql_runs", [{ name: "v2_sql_runs_owner", definition: "(base_id, owner, id DESC)" }]);
};
