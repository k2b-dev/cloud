import { sql } from "@k2b/cloud";
import { withTableLock } from "@k2b/cloud/services/migration-ddl";
import { withoutRoomAccessBackfillEvents } from "./room-access-backfill";

/** Expand only: old releases may still write provider and the IPA mirror during rollout. */
export const migrateAccountSources = async (db: typeof sql = sql): Promise<void> => {
  await withTableLock(db, ["auth.users", "auth.groups", "auth.user_ipa_data"], async (tx) => {
    await tx`SET LOCAL statement_timeout = '10s'`.simple();
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('core.auth.account_sources', 0))`;
    const [installed] = await tx`SELECT 1 FROM pg_attribute WHERE attrelid = 'auth.users'::regclass
      AND attname = 'source' AND NOT attisdropped`;
    if (installed) return;

    // Install columns, backfill and bridges atomically, before either writer generation resumes.
    await tx`LOCK TABLE auth.users, auth.groups, auth.user_ipa_data IN ACCESS EXCLUSIVE MODE`.simple();
    await tx`
      ALTER TABLE auth.users ADD COLUMN source TEXT NOT NULL DEFAULT 'core', ADD COLUMN external_id TEXT,
        ADD COLUMN status TEXT NOT NULL DEFAULT 'active',
        ADD COLUMN status_observed_at TIMESTAMPTZ NOT NULL DEFAULT '-infinity';
      ALTER TABLE auth.groups ADD COLUMN source TEXT NOT NULL DEFAULT 'core', ADD COLUMN external_id TEXT,
        ADD COLUMN status TEXT NOT NULL DEFAULT 'active', ALTER COLUMN provider DROP DEFAULT;
      UPDATE auth.users SET source = CASE provider WHEN 'local' THEN 'core' WHEN 'ipa' THEN 'freeipa' END;
      -- The old lock read included historical Core mirror rows, too.
      UPDATE auth.users u SET external_id = CASE WHEN u.source = 'freeipa' THEN i.ipa_entry_id END,
        status = CASE WHEN i.locked_at IS NULL THEN 'active' ELSE 'locked' END,
        status_observed_at = COALESCE(i.locked_at, '-infinity'::timestamptz)
      FROM auth.user_ipa_data i WHERE i.user_id = u.id;
    `.simple();
    // The existing group trigger fans out to members and every service account, even for this bookkeeping update.
    await withoutRoomAccessBackfillEvents(
      tx,
      "auth.groups",
      () => tx`
      UPDATE auth.groups SET source = CASE provider WHEN 'local' THEN 'core' WHEN 'ipa' THEN 'freeipa' END
    `,
    );
    await tx`
      ALTER TABLE auth.users ALTER COLUMN source DROP DEFAULT,
        ADD CONSTRAINT users_source_provider_check CHECK (
          (source = 'core' AND provider = 'local') OR (source = 'freeipa' AND provider = 'ipa')),
        ADD CONSTRAINT users_status_check CHECK (status IN ('active', 'locked', 'removed')),
        ADD CONSTRAINT users_external_id_check CHECK (source <> 'core' OR external_id IS NULL);
      ALTER TABLE auth.groups ALTER COLUMN source DROP DEFAULT,
        ADD CONSTRAINT groups_source_provider_check CHECK (
          (source = 'core' AND provider = 'local') OR (source = 'freeipa' AND provider = 'ipa')),
        ADD CONSTRAINT groups_status_check CHECK (status IN ('active', 'locked', 'removed')),
        ADD CONSTRAINT groups_external_id_check CHECK (source <> 'core' OR external_id IS NULL);
      CREATE UNIQUE INDEX users_source_external_id ON auth.users(source, external_id) WHERE external_id IS NOT NULL;
    `.simple();
    await tx`
      CREATE FUNCTION auth.account_source_compatibility() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE source_changed boolean; provider_changed boolean;
      BEGIN
        IF NEW.status IS NULL OR NEW.status NOT IN ('active', 'locked', 'removed') THEN
          RAISE EXCEPTION 'Unknown account status' USING ERRCODE = '23514';
        END IF;
        IF TG_OP = 'INSERT' THEN
          -- groups.provider historically defaulted to ipa; users required an explicit provider.
          IF NEW.source IS NULL AND NEW.provider IS NULL AND TG_TABLE_NAME = 'groups' THEN
            NEW.source := 'freeipa';
          END IF;
          IF NEW.source IS NULL THEN
            NEW.source := CASE NEW.provider WHEN 'local' THEN 'core' WHEN 'ipa' THEN 'freeipa' END;
          ELSIF NEW.provider IS NOT NULL AND NEW.provider IS DISTINCT FROM
            (CASE NEW.source WHEN 'core' THEN 'local' WHEN 'freeipa' THEN 'ipa' END) THEN
            RAISE EXCEPTION 'Conflicting account source and provider' USING ERRCODE = '23514';
          END IF;
        ELSE
          source_changed := NEW.source IS DISTINCT FROM OLD.source;
          provider_changed := NEW.provider IS DISTINCT FROM OLD.provider;
          IF provider_changed AND NOT source_changed THEN
            NEW.source := CASE NEW.provider WHEN 'local' THEN 'core' WHEN 'ipa' THEN 'freeipa' END;
          ELSIF provider_changed AND source_changed AND NEW.provider IS DISTINCT FROM
            (CASE NEW.source WHEN 'core' THEN 'local' WHEN 'freeipa' THEN 'ipa' END) THEN
            RAISE EXCEPTION 'Conflicting account source and provider' USING ERRCODE = '23514';
          END IF;
          IF NEW.source IS DISTINCT FROM OLD.source THEN
            NEW.external_id := NULL;
            NEW.status := 'active';
            IF TG_TABLE_NAME = 'users' THEN NEW.status_observed_at := '-infinity'; END IF;
          END IF;
        END IF;
        IF NEW.source IS NULL OR NEW.source NOT IN ('core', 'freeipa') THEN
          RAISE EXCEPTION 'Unknown account source' USING ERRCODE = '23514';
        END IF;
        NEW.provider := CASE NEW.source WHEN 'core' THEN 'local' WHEN 'freeipa' THEN 'ipa' END;
        RETURN NEW;
      END $$;
      CREATE TRIGGER account_source_compatibility BEFORE INSERT OR UPDATE ON auth.users
        FOR EACH ROW EXECUTE FUNCTION auth.account_source_compatibility();
      CREATE TRIGGER account_source_compatibility BEFORE INSERT OR UPDATE ON auth.groups
        FOR EACH ROW EXECUTE FUNCTION auth.account_source_compatibility();

      -- Old writers still own a transaction that revokes credentials when they first record a lock.
      -- New writers update the account first, so this bridge is a no-op for their observations.
      CREATE FUNCTION auth.ipa_account_compatibility() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        UPDATE auth.users u SET external_id = NEW.ipa_entry_id,
          status = CASE WHEN NEW.locked_at IS NOT NULL THEN 'locked' ELSE 'active' END,
          status_observed_at = CASE WHEN NEW.locked_at IS NOT NULL
            THEN GREATEST(u.status_observed_at, NEW.locked_at)
            ELSE u.status_observed_at END
        WHERE u.id = NEW.user_id AND u.source = 'freeipa' AND u.status <> 'removed'
          AND (u.external_id IS DISTINCT FROM NEW.ipa_entry_id
            OR (u.status = 'locked') IS DISTINCT FROM (NEW.locked_at IS NOT NULL)
            OR NEW.locked_at > u.status_observed_at);
        RETURN NEW;
      END $$;
      CREATE TRIGGER ipa_account_compatibility AFTER INSERT OR UPDATE OF ipa_entry_id, locked_at ON auth.user_ipa_data
        FOR EACH ROW EXECUTE FUNCTION auth.ipa_account_compatibility();
    `.simple();
  });
};
