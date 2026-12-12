import { sql } from "@k2b/cloud";
import { withTableLock } from "@k2b/cloud/services/migration-ddl";

/**
 * Expand only: storage for account sources that write through the platform contract.
 *
 * - Ownership fence: `auth.sources.app_owned` stays false until the switch release. Every write of what a source
 *   owns (its accounts' directory fields, its groups, their memberships and managers, the flat compatibility rows)
 *   takes that source's lock shared inside its own transaction (`auth.account_source_owned`) and then reads
 *   `app_owned`. While the source is app-owned, only a transaction that names it in `cloud.account_source` may write;
 *   every other writer, also an older release, fails. Core's administrator decisions (`is_admin`, `admin_claim` and
 *   the `cloud:admin` projection) are not source data and stay writable.
 * - The source lock is a transaction advisory lock, not a lock of the `auth.sources` row, which Core releases before
 *   older Core releases lock FOR UPDATE. Only changing `app_owned` takes it exclusively (a trigger enforces it), so the switch
 *   waits for running writers, and a writer may take it late, after rows it already holds: the only lock it can wait
 *   for belongs to a switch, whose transaction changes nothing else.
 *   `cloud.account_source` and `cloud.account_source_fenced` are cooperative writer markers inside the operator's
 *   trusted database boundary, which every Cloud process shares; they are no authenticated identity.
 * - Handles stay two namespaces (accounts `uid`, groups `name`); existing groups of another source, reservations
 *   and names a source knows bind them. Every handle write, reservation and known-name change takes one advisory
 *   lock, `core.auth.handles`.
 * - Lock order: Core's administrator lock (`core.auth.admins`) first, then accounts and groups (also rows a foreign
 *   key check locks), then the handle lock. A trigger takes the handle lock only after the row it writes is locked.
 */
export const migrateAccountSourceWrites = async (db: typeof sql = sql): Promise<void> => {
  // Reads pg_class with the statement's snapshot: to_regclass would use the session's name cache, which an advisory
  // lock wait does not refresh, so a start that waited for another one would still miss its table.
  const installed = async (query: typeof sql) =>
    (await query`SELECT 1 FROM pg_class WHERE relname = 'source_names' AND relnamespace = 'auth'::regnamespace`).length > 0;
  if (await installed(db)) return;
  await withTableLock(
    db,
    [
      "auth.users",
      "auth.groups",
      "auth.sources",
      "auth.user_groups_v2",
      "auth.group_groups_v2",
      "auth.group_manager_users_v2",
      "auth.group_manager_groups_v2",
      "auth.ipa_user_effective_groups",
    ],
    async (tx) => {
      // Concurrent first starts: the later one waits here (within the lock timeout, then retries) and finds it installed.
      await tx`SELECT pg_advisory_xact_lock(hashtextextended('core.account-source-writes.migrate', 0))`;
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

      -- Triggers run in name order: after account_source_compatibility, which completes NEW.source for older writers,
      -- the fence takes the source lock before the handle check takes the handle lock, as the application writer does.
      -- Each statement of a volatile function takes a new snapshot: the read after the lock sees a committed switch.
      CREATE FUNCTION auth.account_source_owned(p_source text) RETURNS boolean LANGUAGE plpgsql AS $$
      DECLARE v_owned boolean;
      BEGIN
        PERFORM pg_advisory_xact_lock_shared(hashtextextended('core.auth.source:' || p_source, 0));
        SELECT s.app_owned INTO v_owned FROM auth.sources s WHERE s.id = p_source;
        RETURN coalesce(v_owned, false);
      END $$;

      CREATE FUNCTION auth.account_source_fence() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE v_new jsonb; v_old jsonb; v_sources text[]; v_source text; v_owned boolean;
      BEGIN
        IF TG_OP <> 'DELETE' THEN v_new := to_jsonb(NEW); END IF;
        IF TG_OP <> 'INSERT' THEN v_old := to_jsonb(OLD); END IF;
        IF TG_OP = 'UPDATE' AND TG_TABLE_NAME IN ('users', 'groups') THEN
          -- Only the fields a source owns; other updates of the row are no source write.
          IF NOT EXISTS (SELECT 1 FROM unnest(CASE TG_TABLE_NAME
              WHEN 'users' THEN ARRAY['uid', 'mail', 'given_name', 'sn', 'display_name', 'profile', 'status', 'external_id',
                'source', 'account_expires']
              ELSE ARRAY['cn', 'name', 'label', 'description', 'external_id', 'source'] END) AS field
            WHERE v_new -> field IS DISTINCT FROM v_old -> field) THEN
            RETURN NEW;
          END IF;
        END IF;
        -- Core's administrator projection, not a directory membership.
        IF TG_TABLE_NAME = 'ipa_user_effective_groups'
          AND 'cloud:admin' IN (coalesce(v_new ->> 'group_name', ''), coalesce(v_old ->> 'group_name', '')) THEN
          IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
          RETURN NEW;
        END IF;
        IF TG_TABLE_NAME IN ('users', 'groups') THEN
          v_sources := ARRAY[v_new ->> 'source', v_old ->> 'source'];
        ELSIF TG_ARGV[1] = 'users' THEN
          SELECT array_agg(u.source) INTO v_sources FROM auth.users u
            WHERE u.id IN ((v_new ->> TG_ARGV[0])::uuid, (v_old ->> TG_ARGV[0])::uuid);
        ELSE
          SELECT array_agg(g.source) INTO v_sources FROM auth.groups g
            WHERE g.id IN ((v_new ->> TG_ARGV[0])::uuid, (v_old ->> TG_ARGV[0])::uuid);
        END IF;
        FOREACH v_source IN ARRAY coalesce(v_sources, '{}') LOOP
          CONTINUE WHEN v_source IS NULL OR v_source = 'core'
            OR current_setting('cloud.account_source_fenced', true) = v_source;
          v_owned := auth.account_source_owned(v_source);
          IF coalesce(v_owned, false) AND current_setting('cloud.account_source', true) IS DISTINCT FROM v_source THEN
            RAISE EXCEPTION 'An application owns account source %', v_source
              USING ERRCODE = '55000', CONSTRAINT = 'account_source_owned';
          END IF;
          -- The source lock lasts until commit, so this transaction's later writes of the source need no second check.
          PERFORM set_config('cloud.account_source_fenced', v_source, true);
        END LOOP;
        IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER account_source_fence BEFORE INSERT OR DELETE OR UPDATE OF uid, mail, given_name, sn, display_name,
        profile, status, external_id, source, provider, account_expires ON auth.users
        FOR EACH ROW EXECUTE FUNCTION auth.account_source_fence();
      CREATE TRIGGER account_source_fence BEFORE INSERT OR DELETE OR UPDATE OF cn, name, label, description, external_id,
        source, provider ON auth.groups
        FOR EACH ROW EXECUTE FUNCTION auth.account_source_fence();
      CREATE TRIGGER account_source_fence BEFORE INSERT OR DELETE OR UPDATE ON auth.user_groups_v2
        FOR EACH ROW EXECUTE FUNCTION auth.account_source_fence('group_id', 'groups');
      CREATE TRIGGER account_source_fence BEFORE INSERT OR DELETE OR UPDATE ON auth.group_groups_v2
        FOR EACH ROW EXECUTE FUNCTION auth.account_source_fence('parent_group_id', 'groups');
      CREATE TRIGGER account_source_fence BEFORE INSERT OR DELETE OR UPDATE ON auth.group_manager_users_v2
        FOR EACH ROW EXECUTE FUNCTION auth.account_source_fence('group_id', 'groups');
      CREATE TRIGGER account_source_fence BEFORE INSERT OR DELETE OR UPDATE ON auth.group_manager_groups_v2
        FOR EACH ROW EXECUTE FUNCTION auth.account_source_fence('group_id', 'groups');
      CREATE TRIGGER account_source_fence BEFORE INSERT OR DELETE OR UPDATE ON auth.ipa_user_effective_groups
        FOR EACH ROW EXECUTE FUNCTION auth.account_source_fence('user_id', 'users');

      -- The switch waits for running writers of the source. Switch code takes this lock before its UPDATE, so it never
      -- holds the row while it waits.
      CREATE FUNCTION auth.account_source_switch() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM pg_advisory_xact_lock(hashtextextended('core.auth.source:' || OLD.id, 0));
        RETURN NEW;
      END $$;
      CREATE TRIGGER account_source_switch BEFORE UPDATE OF app_owned ON auth.sources
        FOR EACH ROW WHEN (OLD.app_owned IS DISTINCT FROM NEW.app_owned) EXECUTE FUNCTION auth.account_source_switch();

      -- Group handles are names: Core stores its own groups' cn as local:<name>. A group of another source holds its
      -- name against Core's own groups and app-owned sources; Core's built-in directory sync keeps its earlier rules.
      CREATE FUNCTION auth.account_source_handles() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE v_handle text; v_kind text;
      BEGIN
        IF TG_TABLE_NAME = 'users' THEN
          v_handle := NEW.uid; v_kind := 'account';
          IF TG_OP = 'UPDATE' THEN
            IF NEW.uid IS NOT DISTINCT FROM OLD.uid THEN RETURN NEW; END IF;
          END IF;
        ELSE
          v_handle := NEW.name; v_kind := 'group';
          IF TG_OP = 'UPDATE' THEN
            IF NEW.name IS NOT DISTINCT FROM OLD.name THEN RETURN NEW; END IF;
          END IF;
        END IF;
        -- One lock for every handle write, reservation and known-name change; the checks below then see their commits.
        PERFORM pg_advisory_xact_lock(hashtextextended('core.auth.handles', 0));
        IF EXISTS (SELECT 1 FROM auth.handle_reservations r WHERE r.kind = v_kind AND r.handle = v_handle
            AND (r.source IS DISTINCT FROM NEW.source
              OR (r.account_id IS NOT NULL AND r.account_id IS DISTINCT FROM NEW.id)))
          OR EXISTS (SELECT 1 FROM auth.source_names n WHERE n.name = v_handle AND n.source IS DISTINCT FROM NEW.source)
          OR (v_kind = 'group'
            AND EXISTS (SELECT 1 FROM auth.groups g WHERE g.name = v_handle AND g.source IS DISTINCT FROM NEW.source)
            AND (NEW.source = 'core' OR EXISTS (SELECT 1 FROM auth.sources s WHERE s.id = NEW.source AND s.app_owned))) THEN
          RAISE EXCEPTION 'The handle is reserved by an account source' USING ERRCODE = '23505', CONSTRAINT = 'source_handle_reserved';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER account_source_handles BEFORE INSERT OR UPDATE OF uid ON auth.users
        FOR EACH ROW EXECUTE FUNCTION auth.account_source_handles();
      CREATE TRIGGER account_source_handles BEFORE INSERT OR UPDATE OF cn, name ON auth.groups
        FOR EACH ROW EXECUTE FUNCTION auth.account_source_handles();
    `.simple();
    },
  );
};
