import { sql } from "@k2b/cloud";
import { withTableLock } from "@k2b/cloud/services/migration-ddl";
import type { SQL } from "bun";

const hasHelp = async (db: SQL): Promise<boolean> => {
  const [row] = await db<{ present: boolean }[]>`SELECT to_regnamespace('help') IS NOT NULL AS present`;
  return row?.present ?? false;
};

/** #4941: the derived Help catalog outlived its readers by a release. */
export const migrate = async (db: SQL = sql): Promise<void> => {
  if (!(await hasHelp(db))) return;
  await withTableLock(db, ["help.documents", "help.corpora"], async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('core.remove-help-schema', 0))`;
    if (!(await hasHelp(tx))) return;
    // Dropping the tables removes their PK/FK constraints and native/optional BM25 indexes too.
    // RESTRICT is deliberate: unexpected objects or dependencies must roll back this cleanup.
    await tx`DROP TABLE IF EXISTS help.documents RESTRICT`.simple();
    await tx`DROP TABLE IF EXISTS help.corpora RESTRICT`.simple();
    await tx`DROP SCHEMA help RESTRICT`.simple();
  });
};
