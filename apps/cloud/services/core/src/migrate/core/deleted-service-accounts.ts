import { sql } from "@k2b/cloud";
import { createIndexes, replaceTrigger, withTableLock } from "@k2b/cloud/services/migration-ddl";
import type { SQL } from "bun";

/**
 * What a history needs to name a service account that no longer exists. The database fills it, so it does not matter who
 * deletes the account: a function of Cloud, the end of a Code, an app with its own SQL, or a cascade.
 *
 * - Nothing refers to this table, so it grants nothing, and no search for recipients reads it.
 * - The title of an object is never kept, because nobody can check afterwards who managed that object. An account of
 *   Code keeps its technical name without the id of the object, which is enough for the general label.
 * - Its columns do not repeat the names of the facts in `auth.service_accounts`, which have to stay unique in the database.
 * - `kind` is empty for an account of a person with rights of its own, as in `auth.service_accounts`. The account of a
 *   personal agent has none either, but it stays until its person leaves, so it never comes here.
 * - The accounts of a person leave together with the person: a name that somebody gave a key can say something about them.
 * - The functions run with the rights of their owner, so whoever may delete an account or a person needs no right on this
 *   table. Nobody else can put them on a table of their own and write names that way.
 */
export const migrate = async (db: SQL = sql): Promise<void> => {
  // `person_id` has no foreign key: its check would wait for the row of a person who is deleted at the same moment, while
  // that deletion waits for the row of the account. The trigger on `auth.users` below removes the names instead.
  await db`
    CREATE TABLE IF NOT EXISTS auth.deleted_service_accounts (
      id UUID PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT,
      person_id UUID,
      access TEXT NOT NULL,
      deleted_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.simple();
  // The first version of this table wanted a kind, and `CREATE TABLE IF NOT EXISTS` leaves a table that exists as it is.
  const [kindRequired] = await db`SELECT 1 FROM pg_attribute
    WHERE attrelid = 'auth.deleted_service_accounts'::regclass AND attname = 'kind' AND attnotnull`;
  if (kindRequired)
    await withTableLock(db, "auth.deleted_service_accounts", (tx) =>
      tx.unsafe("ALTER TABLE auth.deleted_service_accounts ALTER COLUMN kind DROP NOT NULL").simple(),
    );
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
    END $$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp;
    REVOKE EXECUTE ON FUNCTION auth.keep_service_account_name() FROM PUBLIC;
    CREATE OR REPLACE FUNCTION auth.drop_service_account_names() RETURNS trigger AS $$
    BEGIN
      DELETE FROM auth.deleted_service_accounts WHERE person_id = OLD.id;
      RETURN NULL;
    END $$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp;
    REVOKE EXECUTE ON FUNCTION auth.drop_service_account_names() FROM PUBLIC`.simple();
  await replaceTrigger(
    db,
    "auth.service_accounts",
    "service_account_name_kept",
    "CREATE TRIGGER service_account_name_kept AFTER DELETE ON auth.service_accounts FOR EACH ROW EXECUTE FUNCTION auth.keep_service_account_name()",
  );
  // Postgres runs the triggers of a row in the order of their names, and the cascades (`RI_…`) come before a small letter.
  // The cascade has waited for every deletion of an account by then, so this one sees all the names.
  await replaceTrigger(
    db,
    "auth.users",
    "service_account_names_dropped",
    "CREATE TRIGGER service_account_names_dropped AFTER DELETE ON auth.users FOR EACH ROW EXECUTE FUNCTION auth.drop_service_account_names()",
  );
};
