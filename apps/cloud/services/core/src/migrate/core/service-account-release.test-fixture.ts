import { sql } from "@k2b/cloud";

/** Takes the columns away that say who owns and manages an account, and puts the older checks back. */
export const withoutFacts = async () => {
  await sql`DROP TRIGGER IF EXISTS service_account_facts ON auth.service_accounts`.simple();
  await sql`DROP FUNCTION IF EXISTS auth.fill_service_account_facts()`.simple();
  await sql`CREATE OR REPLACE TRIGGER service_account_credential_transition
    BEFORE UPDATE OF kind, app_id, resource_type, resource_id ON auth.service_accounts
    FOR EACH ROW EXECUTE FUNCTION auth.check_service_account_credential_transition()`.simple();
  await sql`CREATE OR REPLACE FUNCTION auth.check_code_access_permission() RETURNS trigger AS $$
    DECLARE account_kind TEXT;
    BEGIN
      SELECT kind INTO account_kind FROM auth.service_accounts WHERE id = NEW.service_account_id FOR SHARE;
      IF account_kind = 'code' AND NEW.permission = 'admin' THEN
        RAISE EXCEPTION 'Code accounts cannot receive admin access' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql;
    CREATE OR REPLACE FUNCTION auth.check_code_access_transition() RETURNS trigger AS $$
    BEGIN
      IF NEW.kind = 'code' AND EXISTS (SELECT 1 FROM auth.access WHERE service_account_id = NEW.id AND permission = 'admin') THEN
        RAISE EXCEPTION 'Code accounts cannot retain admin access' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql;
    CREATE OR REPLACE TRIGGER code_access_transition BEFORE UPDATE OF kind ON auth.service_accounts
      FOR EACH ROW EXECUTE FUNCTION auth.check_code_access_transition()`.simple();
  await sql`ALTER TABLE auth.service_accounts DROP COLUMN IF EXISTS owned_by_user_id, DROP COLUMN IF EXISTS owned_by_type,
    DROP COLUMN IF EXISTS owned_by_id, DROP COLUMN IF EXISTS account_access, DROP COLUMN IF EXISTS managed_by_app,
    DROP COLUMN IF EXISTS managed_for_type, DROP COLUMN IF EXISTS managed_for_id`.simple();
  await sql`CREATE OR REPLACE FUNCTION code.guard_account() RETURNS TRIGGER AS $$
    BEGIN
      IF NEW.service_account_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM auth.service_accounts WHERE id = NEW.service_account_id
        AND kind = 'code' AND name = CASE WHEN NEW.owner_kind = 'app' THEN 'code:app:' || NEW.owner_app_id ELSE 'code:' || NEW.owner_type || ':' || NEW.owner_id END) THEN
        RAISE EXCEPTION 'invalid code account' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql`.simple();
};

/** The tables of accounts and keys as the release cloud-v0.102.0 leaves them. */
export const toReleaseSchema = async () => {
  await sql`DROP TABLE auth.changeover_disabled_accounts, auth.service_account_changeover;
    ALTER TABLE auth.service_accounts DROP CONSTRAINT service_accounts_status_check, DROP COLUMN awaits_app,
      ADD CONSTRAINT service_accounts_status_check CHECK (status IN ('active', 'disabled'));
    DROP TRIGGER service_account_name_kept ON auth.service_accounts;
    DROP TRIGGER service_account_names_dropped ON auth.users;
    DROP FUNCTION auth.keep_service_account_name(), auth.drop_service_account_names();
    DROP TABLE auth.deleted_service_accounts;
    ALTER TABLE auth.service_account_credentials ALTER COLUMN scopes SET NOT NULL;
    CREATE UNIQUE INDEX uniq_service_accounts_user_delegated ON auth.service_accounts(delegated_user_id)
      WHERE kind = 'user_delegated' AND delegated_user_id IS NOT NULL;
    CREATE OR REPLACE FUNCTION auth.is_managed_without_keys(account auth.service_accounts) RETURNS boolean AS $$
      SELECT false
    $$ LANGUAGE sql IMMUTABLE`.simple();
  await withoutFacts();
};
