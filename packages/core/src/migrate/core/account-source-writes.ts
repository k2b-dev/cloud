import { sql } from "@k2b/cloud";
import { withTableLock } from "@k2b/cloud/services/migration-ddl";

/**
 * Expand only: storage for account sources that write through the platform contract.
 * `auth.sources.app_owned` stays false until the switch release, so Core's own FreeIPA sync remains the only writer.
 * Handles stay two namespaces (accounts, groups); reservations and names a source knows bind both through a trigger,
 * so every writer, also an older release, obeys them.
 */
export const migrateAccountSourceWrites = async (db: typeof sql = sql): Promise<void> => {
  const installed = async (query: typeof sql) => (await query`SELECT 1 WHERE to_regclass('auth.source_names') IS NOT NULL`).length > 0;
  if (await installed(db)) return;
  await withTableLock(db, ["auth.users", "auth.groups", "auth.sources"], async (tx) => {
    await tx`SET LOCAL statement_timeout = '10s'`.simple();
    if (await installed(tx)) return;
    await tx`
      ALTER TABLE auth.sources ADD COLUMN app_owned boolean NOT NULL DEFAULT false,
        ADD COLUMN sync_generation bigint NOT NULL DEFAULT 0,
        ADD COLUMN final_observed_at timestamptz NOT NULL DEFAULT '-infinity';
      ALTER TABLE auth.users ADD COLUMN source_observed_at timestamptz NOT NULL DEFAULT '-infinity';
      CREATE TABLE auth.handle_reservations (
        kind text NOT NULL CHECK (kind IN ('account', 'group')),
        handle text NOT NULL,
        source text NOT NULL REFERENCES auth.sources(id) ON DELETE CASCADE,
        account_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY (kind, handle),
        CHECK (kind = 'account' OR account_id IS NULL)
      );
      CREATE TABLE auth.source_id_ranges (
        source text NOT NULL REFERENCES auth.sources(id) ON DELETE CASCADE,
        first_id bigint NOT NULL CHECK (first_id >= 0),
        last_id bigint NOT NULL,
        PRIMARY KEY (source, first_id),
        CHECK (last_id >= first_id)
      );
      CREATE TABLE auth.source_names (
        source text NOT NULL REFERENCES auth.sources(id) ON DELETE CASCADE,
        name text NOT NULL,
        PRIMARY KEY (source, name)
      );
      CREATE INDEX source_names_name ON auth.source_names(name);

      -- Runs after account_source_compatibility (name order), which completes NEW.source for older writers.
      CREATE FUNCTION auth.account_source_handles() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE v_handle text; v_kind text;
      BEGIN
        IF TG_TABLE_NAME = 'users' THEN
          v_handle := NEW.uid; v_kind := 'account';
          IF TG_OP = 'UPDATE' AND NEW.uid IS NOT DISTINCT FROM OLD.uid THEN RETURN NEW; END IF;
        ELSE
          v_handle := NEW.cn; v_kind := 'group';
          IF TG_OP = 'UPDATE' AND NEW.cn IS NOT DISTINCT FROM OLD.cn THEN RETURN NEW; END IF;
        END IF;
        IF EXISTS (SELECT 1 FROM auth.handle_reservations r WHERE r.kind = v_kind AND r.handle = v_handle
            AND (r.source IS DISTINCT FROM NEW.source
              OR (r.account_id IS NOT NULL AND r.account_id IS DISTINCT FROM NEW.id)))
          OR EXISTS (SELECT 1 FROM auth.source_names n WHERE n.name = v_handle AND n.source IS DISTINCT FROM NEW.source) THEN
          RAISE EXCEPTION 'The handle is reserved by an account source' USING ERRCODE = '23505', CONSTRAINT = 'source_handle_reserved';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER account_source_handles BEFORE INSERT OR UPDATE OF uid ON auth.users
        FOR EACH ROW EXECUTE FUNCTION auth.account_source_handles();
      CREATE TRIGGER account_source_handles BEFORE INSERT OR UPDATE OF cn ON auth.groups
        FOR EACH ROW EXECUTE FUNCTION auth.account_source_handles();
    `.simple();
  });
};
