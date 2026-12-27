import { sql } from "@k2b/cloud";
import { createIndexes, replaceTrigger } from "@k2b/cloud/services/migration-ddl";
import type { SQL } from "bun";

/**
 * What a history needs to name a service account that no longer exists. The database fills it, so it does not matter who
 * deletes the account: a function of Cloud, the end of a Code, an app with its own SQL, or a cascade.
 *
 * - Nothing refers to this table, so it grants nothing, and no search for recipients reads it.
 * - The title of an object is never kept, because nobody can check afterwards who managed that object. An account of
 *   Code keeps its technical name without the id of the object, which is enough for the general label.
 * - Its columns do not repeat the names of the facts in `auth.service_accounts`, which have to stay unique in the database.
 * - The accounts of a person leave together with the person: a name that somebody gave a key can say something about them.
 */
export const migrate = async (db: SQL = sql): Promise<void> => {
  await db`
    CREATE TABLE IF NOT EXISTS auth.deleted_service_accounts (
      id UUID PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      person_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
      access TEXT NOT NULL,
      deleted_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.simple();
  await createIndexes(db, "auth.deleted_service_accounts", [
    { name: "idx_deleted_service_accounts_person", definition: "(person_id) WHERE person_id IS NOT NULL" },
  ]);
  // When a person is deleted, their row is already gone at the time the cascade reaches the accounts.
  await db`CREATE OR REPLACE FUNCTION auth.keep_service_account_name() RETURNS trigger AS $$
    BEGIN
      INSERT INTO auth.deleted_service_accounts(id, name, kind, person_id, access)
      SELECT OLD.id, regexp_replace(OLD.name, '^(code:[^:]*[.][^:]*:).+$', '\\1deleted'), OLD.kind, OLD.owned_by_user_id, OLD.account_access
      WHERE OLD.owned_by_user_id IS NULL OR EXISTS (SELECT 1 FROM auth.users person WHERE person.id = OLD.owned_by_user_id)
      ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, kind = EXCLUDED.kind, person_id = EXCLUDED.person_id,
        access = EXCLUDED.access, deleted_at = now();
      RETURN NULL;
    END $$ LANGUAGE plpgsql`.simple();
  await replaceTrigger(
    db,
    "auth.service_accounts",
    "service_account_name_kept",
    "CREATE TRIGGER service_account_name_kept AFTER DELETE ON auth.service_accounts FOR EACH ROW EXECUTE FUNCTION auth.keep_service_account_name()",
  );
};
