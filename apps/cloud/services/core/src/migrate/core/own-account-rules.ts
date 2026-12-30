import { sql } from "@k2b/cloud";
import { replaceTrigger } from "@k2b/cloud/services/migration-ddl";
import type { SQL } from "bun";

/** SQL: the account `alias` belongs to a person and has rights of its own. */
const ofPersonWithOwnRights = (alias: string) => `(${alias}.owned_by_user_id IS NOT NULL AND ${alias}.account_access = 'own')`;

/**
 * The ID of a service account never changes. So whatever refers to an account was written for this account.
 *
 * An account of a person with rights of its own signs in only with an API key without scopes, no mandate acts as it, and a
 * grant to it has a basis (`access-basis.ts`) and is never Manage. The database keeps this rule for every writer, also for an
 * app that brings an older `@k2b/cloud`.
 *
 * All of this holds when a key, a mandate, a grant or an account is added and when one is changed, also when one statement
 * does several of these. The key, the mandate and the grant are checked at the end of their statement, after their foreign
 * key: only then is the account there for sure, whoever added it. They lock it, so of two changes at the same time the later
 * one sees the earlier one. A grant that stays at its account needs no lock, because an account with grants keeps its owner
 * and whose rights it uses. An older Core writes the text of its own functions again at every start, so everything here has a
 * name that no release knows.
 */
export const migrate = async (db: SQL = sql): Promise<void> => {
  await db
    .unsafe(`CREATE OR REPLACE FUNCTION auth.own_account_of_person_locked(account_id uuid) RETURNS boolean AS $$
    DECLARE own boolean;
    BEGIN
      SELECT ${ofPersonWithOwnRights("account")} INTO own FROM auth.service_accounts account WHERE account.id = account_id FOR SHARE;
      -- The foreign key has found the account before, so somebody has deleted it meanwhile.
      IF NOT FOUND THEN
        RAISE EXCEPTION 'The service account no longer exists' USING ERRCODE = '23503';
      END IF;
      RETURN COALESCE(own, false);
    END $$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp;
    REVOKE EXECUTE ON FUNCTION auth.own_account_of_person_locked(uuid) FROM PUBLIC;
    CREATE OR REPLACE FUNCTION auth.refuse_scopes_of_own_account() RETURNS trigger AS $$
    BEGIN
      IF auth.own_account_of_person_locked(NEW.service_account_id) THEN
        RAISE EXCEPTION 'An account of a person with rights of its own has only API keys without scopes' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp;
    REVOKE EXECUTE ON FUNCTION auth.refuse_scopes_of_own_account() FROM PUBLIC;
    CREATE OR REPLACE FUNCTION auth.refuse_mandate_of_own_account() RETURNS trigger AS $$
    BEGIN
      IF auth.own_account_of_person_locked(NEW.subject_service_account_id) THEN
        RAISE EXCEPTION 'An account of a person with rights of its own cannot be the subject of a mandate' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp;
    REVOKE EXECUTE ON FUNCTION auth.refuse_mandate_of_own_account() FROM PUBLIC;
    CREATE OR REPLACE FUNCTION auth.refuse_grant_of_own_account_without_basis() RETURNS trigger AS $$
    DECLARE own boolean;
    BEGIN
      IF TG_OP = 'UPDATE' AND NEW.service_account_id IS NOT DISTINCT FROM OLD.service_account_id THEN
        -- Without a lock: whoever deletes the account holds it already and waits for this grant.
        SELECT ${ofPersonWithOwnRights("account")} INTO own FROM auth.service_accounts account WHERE account.id = NEW.service_account_id;
      ELSE
        own := auth.own_account_of_person_locked(NEW.service_account_id);
      END IF;
      IF own THEN
        IF NEW.permission = 'admin' THEN
          RAISE EXCEPTION 'An account of a person with rights of its own cannot receive admin access' USING ERRCODE = '23514';
        END IF;
        RAISE EXCEPTION 'A grant to an account of a person with rights of its own needs a basis' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp;
    REVOKE EXECUTE ON FUNCTION auth.refuse_grant_of_own_account_without_basis() FROM PUBLIC;
    CREATE OR REPLACE FUNCTION auth.refuse_own_account_with_scopes_or_mandate() RETURNS trigger AS $$
    BEGIN
      -- An older view of the data does not show a key or a mandate that came after it.
      IF current_setting('transaction_isolation') <> 'read committed' THEN
        RAISE EXCEPTION 'Giving an account of a person rights of its own needs a READ COMMITTED transaction' USING ERRCODE = '25000';
      END IF;
      IF EXISTS (SELECT 1 FROM auth.service_account_credentials WHERE service_account_id = NEW.id AND (kind <> 'api_token' OR scopes IS NOT NULL))
        OR EXISTS (SELECT 1 FROM auth.mandates WHERE subject_service_account_id = NEW.id) THEN
        RAISE EXCEPTION 'An account of a person with rights of its own has only API keys without scopes and no mandate' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp;
    REVOKE EXECUTE ON FUNCTION auth.refuse_own_account_with_scopes_or_mandate() FROM PUBLIC;
    CREATE OR REPLACE FUNCTION auth.refuse_changed_service_account_id() RETURNS trigger AS $$
    BEGIN
      RAISE EXCEPTION 'The ID of a service account never changes. Create a new account instead.' USING ERRCODE = '23514';
    END $$ LANGUAGE plpgsql`)
    .simple();
  await replaceTrigger(
    db,
    "auth.service_accounts",
    "service_account_id_kept",
    "CREATE TRIGGER service_account_id_kept BEFORE UPDATE OF id ON auth.service_accounts FOR EACH ROW WHEN ((new.id IS DISTINCT FROM old.id)) EXECUTE FUNCTION auth.refuse_changed_service_account_id()",
  );
  // Postgres runs triggers in the order of their names, and those of a foreign key start with "RI_". So the account is found.
  await replaceTrigger(
    db,
    "auth.service_account_credentials",
    "own_account_key_without_scopes",
    "CREATE TRIGGER own_account_key_without_scopes AFTER INSERT OR UPDATE OF service_account_id, kind, scopes ON auth.service_account_credentials FOR EACH ROW WHEN (((new.kind <> 'api_token'::text) OR (new.scopes IS NOT NULL))) EXECUTE FUNCTION auth.refuse_scopes_of_own_account()",
  );
  await replaceTrigger(
    db,
    "auth.mandates",
    "own_account_without_mandate",
    "CREATE TRIGGER own_account_without_mandate AFTER INSERT OR UPDATE OF subject_service_account_id ON auth.mandates FOR EACH ROW WHEN ((new.subject_service_account_id IS NOT NULL)) EXECUTE FUNCTION auth.refuse_mandate_of_own_account()",
  );
  // The change of an account that has grants is refused by access_basis_transition.
  await replaceTrigger(
    db,
    "auth.access",
    "own_account_grant_with_basis",
    "CREATE TRIGGER own_account_grant_with_basis AFTER INSERT OR UPDATE OF service_account_id, permission, basis_id ON auth.access FOR EACH ROW WHEN (((new.service_account_id IS NOT NULL) AND ((new.basis_id IS NULL) OR (new.permission = 'admin'::auth.permission_level)))) EXECUTE FUNCTION auth.refuse_grant_of_own_account_without_basis()",
  );
  // After the update, because another trigger of the table may fill the owner before it. A new account needs no trigger: what
  // refers to it is written after it or checked after it.
  await replaceTrigger(
    db,
    "auth.service_accounts",
    "own_account_transition",
    "CREATE TRIGGER own_account_transition AFTER UPDATE ON auth.service_accounts FOR EACH ROW WHEN (((new.owned_by_user_id IS NOT NULL) AND (new.account_access = 'own'::text) AND ((new.owned_by_user_id IS DISTINCT FROM old.owned_by_user_id) OR (new.account_access IS DISTINCT FROM old.account_access)))) EXECUTE FUNCTION auth.refuse_own_account_with_scopes_or_mandate()",
  );
};
