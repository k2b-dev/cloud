import { sql } from "@k2b/cloud";
import { replaceTrigger } from "@k2b/cloud/services/migration-ddl";
import type { SQL } from "bun";

/**
 * A mandate can act with an account that has all rights of its person. It then works only while both are active, and only
 * the person brings it back after they were not: a lock, an expired account and a disabled account pause it.
 *
 * The database does this, because many write here: the sync with FreeIPA, the administration, the lifecycle of accounts and
 * applications with an older `@k2b/cloud`. An account that runs out writes nothing. So the pause comes with the change that
 * would let the mandate work again.
 *
 * Whoever creates or resumes a mandate locks the person first and the account after it. Whoever locks the person or
 * disables the account waits for that, sees the mandate and pauses it. An older Core writes the text of its own functions
 * again at every start, so everything here has a name that no release knows.
 */
export const migrate = async (db: SQL = sql): Promise<void> => {
  await db
    .unsafe(`CREATE OR REPLACE FUNCTION auth.pause_mandates_of_owner_accounts(account_ids uuid[], cause text) RETURNS void AS $$
    BEGIN
      -- An older view of the data does not show a mandate that came after it.
      IF current_setting('transaction_isolation') <> 'read committed' THEN
        RAISE EXCEPTION 'Locking or unlocking a person or a service account needs a READ COMMITTED transaction' USING ERRCODE = '25000';
      END IF;
      -- Most changes meet no mandate. In a new database a person can also change before the audit log has its table.
      IF NOT EXISTS (SELECT 1 FROM auth.mandates WHERE subject_service_account_id = ANY(account_ids) AND state = 'active') THEN
        RETURN;
      END IF;
      WITH paused AS (
        UPDATE auth.mandates SET state = 'paused', revision = revision + 1, updated_at = now()
        WHERE subject_service_account_id = ANY(account_ids) AND state = 'active'
        RETURNING id, subject_service_account_id, owner_app_id, workload_type, workload_id
      )
      INSERT INTO audit.events (action, outcome, target_type, target_id, reason, metadata)
      SELECT 'mandate.pause', 'allowed', 'mandate', paused.id::text, cause, jsonb_build_object('automatic', true,
        'serviceAccountId', paused.subject_service_account_id, 'ownerAppId', paused.owner_app_id, 'workloadType', paused.workload_type, 'workloadId', paused.workload_id)
      FROM paused;
    END $$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp;
    REVOKE EXECUTE ON FUNCTION auth.pause_mandates_of_owner_accounts(uuid[], text) FROM PUBLIC;

    CREATE OR REPLACE FUNCTION auth.pause_owner_mandates_with_person() RETURNS trigger AS $$
    DECLARE
      worked boolean := OLD.status = 'active' AND (OLD.account_expires IS NULL OR OLD.account_expires > clock_timestamp());
      works boolean := NEW.status = 'active' AND (NEW.account_expires IS NULL OR NEW.account_expires > clock_timestamp());
    BEGIN
      IF worked AND works THEN
        RETURN NEW;
      END IF;
      PERFORM auth.pause_mandates_of_owner_accounts(ARRAY(
        SELECT id FROM auth.service_accounts WHERE owned_by_user_id = NEW.id AND account_access = 'owner'
      ), CASE
        WHEN NEW.status = 'removed' THEN 'The person was removed from their account source'
        WHEN NEW.status <> 'active' THEN 'The person was locked'
        WHEN NOT works THEN 'The account of the person has expired'
        WHEN OLD.status <> 'active' THEN 'The person had been locked'
        ELSE 'The account of the person had expired'
      END);
      RETURN NEW;
    END $$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp;
    REVOKE EXECUTE ON FUNCTION auth.pause_owner_mandates_with_person() FROM PUBLIC;

    CREATE OR REPLACE FUNCTION auth.pause_owner_mandates_with_account() RETURNS trigger AS $$
    BEGIN
      PERFORM auth.pause_mandates_of_owner_accounts(ARRAY[NEW.id], CASE
        WHEN NEW.status <> 'active' THEN 'The service account was disabled'
        WHEN OLD.status <> 'active' THEN 'The service account had been disabled'
        ELSE 'The service account got another owner or other rights'
      END);
      RETURN NEW;
    END $$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp;
    REVOKE EXECUTE ON FUNCTION auth.pause_owner_mandates_with_account() FROM PUBLIC;

    CREATE OR REPLACE FUNCTION auth.check_active_owner_mandate() RETURNS trigger AS $$
    DECLARE person uuid;
    BEGIN
      SELECT owned_by_user_id INTO person FROM auth.service_accounts
      WHERE id = NEW.subject_service_account_id AND account_access = 'owner';
      IF NOT FOUND THEN
        RETURN NEW;
      END IF;
      IF NEW.created_by_user_id IS DISTINCT FROM person THEN
        RAISE EXCEPTION 'Only the person who owns the service account creates a mandate for it' USING ERRCODE = '23514';
      END IF;
      PERFORM 1 FROM auth.users WHERE id = person FOR SHARE;
      PERFORM 1 FROM auth.service_accounts WHERE id = NEW.subject_service_account_id FOR SHARE;
      -- Each statement sees what was written before it, so this one sees what the two locks have waited for.
      PERFORM 1 FROM auth.service_accounts account JOIN auth.users owner ON owner.id = account.owned_by_user_id
      WHERE account.id = NEW.subject_service_account_id AND account.account_access = 'owner' AND account.status = 'active'
        AND owner.id = person AND owner.status = 'active'
        AND (owner.account_expires IS NULL OR owner.account_expires > clock_timestamp());
      IF NOT FOUND THEN
        -- The mandate of an agent comes with the agent, also for somebody who cannot sign in. Only this place decides which of
        -- them it pauses, because the time of a person can run out at any moment, and one refusal would stop all the others.
        IF NEW.owner_app_id = 'core' AND NEW.workload_type = 'agent' AND NEW.policy IS NULL THEN
          IF TG_OP = 'INSERT' THEN
            UPDATE auth.mandates SET state = 'paused' WHERE id = NEW.id;
            RETURN NEW;
          END IF;
          RAISE EXCEPTION 'The agent or its person is not active, so the agent stays stopped' USING ERRCODE = '23514', CONSTRAINT = 'ai_agent_stays_stopped';
        END IF;
        RAISE EXCEPTION 'The service account of the mandate or its person is not active' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp;
    REVOKE EXECUTE ON FUNCTION auth.check_active_owner_mandate() FROM PUBLIC;

    CREATE OR REPLACE FUNCTION auth.check_owner_mandate_policy() RETURNS trigger AS $$
    BEGIN
      -- Only the person widens the policy. The function that checks this says so here; an older version does not know it.
      -- The steps that remove an application for good say so too: they only take it out of the policies.
      IF COALESCE(current_setting('cloud.checked_mandate_policy', true), '') NOT IN (NEW.id::text, 'application_removed') AND EXISTS (
        SELECT 1 FROM auth.service_accounts WHERE id = NEW.subject_service_account_id AND account_access = 'owner'
      ) THEN
        RAISE EXCEPTION 'This version of Cloud cannot change the policy of this mandate' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp;
    REVOKE EXECUTE ON FUNCTION auth.check_owner_mandate_policy() FROM PUBLIC`)
    .simple();
  await replaceTrigger(
    db,
    "auth.users",
    "owner_mandates_with_person",
    "CREATE TRIGGER owner_mandates_with_person AFTER UPDATE ON auth.users FOR EACH ROW WHEN (((new.status IS DISTINCT FROM old.status) OR (new.account_expires IS DISTINCT FROM old.account_expires))) EXECUTE FUNCTION auth.pause_owner_mandates_with_person()",
  );
  await replaceTrigger(
    db,
    "auth.service_accounts",
    "owner_mandates_with_account",
    "CREATE TRIGGER owner_mandates_with_account AFTER UPDATE ON auth.service_accounts FOR EACH ROW WHEN ((((old.account_access = 'owner'::text) OR (new.account_access = 'owner'::text)) AND ((new.status IS DISTINCT FROM old.status) OR (new.owned_by_user_id IS DISTINCT FROM old.owned_by_user_id) OR (new.account_access IS DISTINCT FROM old.account_access)))) EXECUTE FUNCTION auth.pause_owner_mandates_with_account()",
  );
  // After the insert, so the foreign key has found the account.
  await replaceTrigger(
    db,
    "auth.mandates",
    "owner_mandate_active",
    "CREATE TRIGGER owner_mandate_active AFTER INSERT OR UPDATE OF state, subject_service_account_id ON auth.mandates FOR EACH ROW WHEN (((new.state = 'active'::text) AND (new.subject_service_account_id IS NOT NULL))) EXECUTE FUNCTION auth.check_active_owner_mandate()",
  );
  await replaceTrigger(
    db,
    "auth.mandates",
    "owner_mandate_policy",
    "CREATE TRIGGER owner_mandate_policy AFTER UPDATE OF policy ON auth.mandates FOR EACH ROW WHEN (((new.policy IS DISTINCT FROM old.policy) AND (new.subject_service_account_id IS NOT NULL))) EXECUTE FUNCTION auth.check_owner_mandate_policy()",
  );
};
