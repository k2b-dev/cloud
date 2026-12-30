import { sql } from "@k2b/cloud";
import { createIndexes, replaceTrigger } from "@k2b/cloud/services/migration-ddl";
import { OBJECT_ENDED_CONSTRAINT, objectLockKeySql } from "@k2b/cloud/services/resource-end";
import type { SQL } from "bun";

/**
 * Rules for the accounts of objects and for the accounts that an app looks after.
 *
 * An older Core writes its own text of its functions again at every start. So each rule here stands in a function and a
 * trigger with a name that no release before had, and it does not rely on a newer text of an older function.
 *
 * - `auth.ended_resources` keeps that an object has ended. No account can be or become active there, whichever app or Core
 *   asks. A disabled one can be added, moved and changed. Whoever adds or moves an account, also a disabled one, takes the
 *   same lock on type and id as the end of the object, so one of them sees the other. The check reads with the rights of
 *   its owner: whoever may add an account needs no right on the table.
 * - A rule that looks for what somebody else may have added meanwhile refuses every level except READ COMMITTED. It does
 *   not refuse an account that stays or becomes disabled.
 * - An account that an app looks after gets no key and no "Manage". Exempt from the first is the account with which an app
 *   itself signs in. The key and the grant are checked after they are written, as in `own-account-rules.ts`, so the rule also
 *   holds when one statement adds the account and its key or permission. The accounts of Code are among them, so the triggers
 *   `code_access_permission` and `code_access_transition` of an older Core say nothing more. This Core writes them no longer;
 *   where one stands, it stays.
 */
export const migrate = async (db: SQL = sql): Promise<void> => {
  await db`
    CREATE TABLE IF NOT EXISTS auth.ended_resources (
      type TEXT NOT NULL,
      id TEXT NOT NULL,
      ended_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (type, id)
    )
  `.simple();
  await createIndexes(db, "auth.service_accounts", [
    { name: "idx_service_accounts_owner_object", definition: "(owned_by_type, owned_by_id) WHERE owned_by_type IS NOT NULL" },
  ]);
  await db
    .unsafe(`CREATE OR REPLACE FUNCTION auth.refuse_account_of_ended_object() RETURNS trigger AS $$
    DECLARE added boolean := TG_OP = 'INSERT' OR (NEW.owned_by_type, NEW.owned_by_id) IS DISTINCT FROM (OLD.owned_by_type, OLD.owned_by_id);
    BEGIN
      -- An older view of the data does not show an end that came after it.
      IF NEW.status <> 'disabled' AND (added OR OLD.status = 'disabled')
        AND current_setting('transaction_isolation') <> 'read committed' THEN
        RAISE EXCEPTION 'Adding, moving or enabling an account of an object needs a READ COMMITTED transaction' USING ERRCODE = '25000';
      END IF;
      -- Also for a disabled account, because the same transaction can enable it. Enabling takes no lock here: whoever enables
      -- holds the row already, and the end holds this lock while it waits for the row, so they would block each other.
      IF added THEN
        PERFORM pg_advisory_xact_lock_shared(${objectLockKeySql("NEW.owned_by_type", "NEW.owned_by_id")});
      END IF;
      IF NEW.status <> 'disabled' AND EXISTS (SELECT 1 FROM auth.ended_resources ended
        WHERE ended.type = NEW.owned_by_type AND ended.id = NEW.owned_by_id) THEN
        RAISE EXCEPTION 'The object of this account no longer exists' USING ERRCODE = '23514', CONSTRAINT = '${OBJECT_ENDED_CONSTRAINT}';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp;
    REVOKE EXECUTE ON FUNCTION auth.refuse_account_of_ended_object() FROM PUBLIC;
    CREATE OR REPLACE FUNCTION auth.refuse_key_of_managed_account() RETURNS trigger AS $$
    DECLARE account record;
    BEGIN
      -- Locked, so that no app takes the account over at the same moment.
      SELECT managed_by_app, managed_for_type, owned_by_type, owned_by_id INTO account
        FROM auth.service_accounts WHERE id = NEW.service_account_id FOR SHARE;
      -- The foreign key has found the account before, so somebody has deleted it meanwhile.
      IF NOT FOUND THEN
        RAISE EXCEPTION 'The service account no longer exists' USING ERRCODE = '23503';
      END IF;
      IF account.managed_by_app IS NOT NULL AND (account.owned_by_type = 'cloud.app'
        AND account.owned_by_id = account.managed_by_app AND account.managed_for_type IS NULL) IS NOT TRUE THEN
        RAISE EXCEPTION 'An app manages this account, so it cannot hold credentials' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp;
    REVOKE EXECUTE ON FUNCTION auth.refuse_key_of_managed_account() FROM PUBLIC;
    CREATE OR REPLACE FUNCTION auth.refuse_manage_of_managed_account() RETURNS trigger AS $$
    DECLARE manager TEXT;
    BEGIN
      SELECT managed_by_app INTO manager FROM auth.service_accounts WHERE id = NEW.service_account_id FOR SHARE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'The service account no longer exists' USING ERRCODE = '23503';
      END IF;
      IF manager IS NOT NULL THEN
        RAISE EXCEPTION 'An account that an app looks after cannot receive admin access' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp;
    REVOKE EXECUTE ON FUNCTION auth.refuse_manage_of_managed_account() FROM PUBLIC;
    CREATE OR REPLACE FUNCTION auth.refuse_managed_account_with_rights() RETURNS trigger AS $$
    BEGIN
      -- An older view of the data does not show a key or a grant that came after it.
      IF current_setting('transaction_isolation') <> 'read committed' THEN
        -- A start of Core can end here, when the whole database has a stricter default.
        RAISE EXCEPTION 'Taking over an account needs a READ COMMITTED transaction. If the database has another default, set it to READ COMMITTED and start Core again.'
          USING ERRCODE = '25000';
      END IF;
      IF (NEW.owned_by_type = 'cloud.app' AND NEW.owned_by_id = NEW.managed_by_app AND NEW.managed_for_type IS NULL) IS NOT TRUE
        AND EXISTS (SELECT 1 FROM auth.service_account_credentials WHERE service_account_id = NEW.id) THEN
        RAISE EXCEPTION 'Account credentials do not match its kind or binding' USING ERRCODE = '23514';
      END IF;
      IF EXISTS (SELECT 1 FROM auth.access WHERE service_account_id = NEW.id AND permission = 'admin') THEN
        RAISE EXCEPTION 'An account that an app looks after cannot keep admin access' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql`)
    .simple();
  // Named to run after service_account_facts, which fills the owner for a writer that knows only the older columns. So the
  // list has every column from which that one takes an owner that is an object; for Code these are the kind and the name.
  await replaceTrigger(
    db,
    "auth.service_accounts",
    "service_account_object_ended",
    "CREATE TRIGGER service_account_object_ended BEFORE INSERT OR UPDATE OF status, owned_by_type, owned_by_id, kind, name, app_id, resource_type, resource_id ON auth.service_accounts FOR EACH ROW WHEN (((new.owned_by_type IS NOT NULL) AND (new.owned_by_type <> 'cloud.app'::text))) EXECUTE FUNCTION auth.refuse_account_of_ended_object()",
  );
  // Postgres runs triggers in the order of their names, and those of a foreign key start with "RI_". So the account is found.
  await replaceTrigger(
    db,
    "auth.service_account_credentials",
    "service_account_credential_unmanaged",
    "CREATE TRIGGER service_account_credential_unmanaged AFTER INSERT OR UPDATE OF service_account_id, kind ON auth.service_account_credentials FOR EACH ROW EXECUTE FUNCTION auth.refuse_key_of_managed_account()",
  );
  await replaceTrigger(
    db,
    "auth.access",
    "managed_account_permission",
    "CREATE TRIGGER managed_account_permission AFTER INSERT OR UPDATE OF service_account_id, permission ON auth.access FOR EACH ROW WHEN (((new.permission = 'admin'::auth.permission_level) AND (new.service_account_id IS NOT NULL))) EXECUTE FUNCTION auth.refuse_manage_of_managed_account()",
  );
  // After the update, because another trigger of the table may fill managed_by_app before it.
  await replaceTrigger(
    db,
    "auth.service_accounts",
    "managed_account_transition",
    "CREATE TRIGGER managed_account_transition AFTER UPDATE ON auth.service_accounts FOR EACH ROW WHEN (((new.managed_by_app IS NOT NULL) AND ((new.managed_by_app IS DISTINCT FROM old.managed_by_app) OR (new.managed_for_type IS DISTINCT FROM old.managed_for_type) OR (new.owned_by_type IS DISTINCT FROM old.owned_by_type) OR (new.owned_by_id IS DISTINCT FROM old.owned_by_id)))) EXECUTE FUNCTION auth.refuse_managed_account_with_rights()",
  );
};
