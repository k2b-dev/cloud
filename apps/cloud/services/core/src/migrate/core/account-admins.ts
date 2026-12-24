import { sql } from "@k2b/cloud";
import { addColumns, withTableLock } from "@k2b/cloud/services/migration-ddl";
import { invalidateSettingsCache } from "@k2b/cloud/services/settings";
import { decryptValue, encryptValue } from "@k2b/cloud/services/settings/crypto";
import type { TransactionSQL } from "bun";
import { withoutRoomAccessBackfillEvents } from "./room-access-backfill";

/** Expand identity storage before other Core setup steps can use the current account contract.
 * Mapping, population comparison and audit still commit together in migrateAccountAdmins.
 */
const expandAccountAdminSchema = async (tx: TransactionSQL): Promise<void> => {
  await addColumns(tx, "auth.users", { account_expires_observed_at: "TIMESTAMPTZ NOT NULL DEFAULT '-infinity'" });
  const [installed] = await tx`SELECT 1 FROM pg_attribute WHERE attrelid='auth.users'::regclass
    AND attname='is_admin' AND NOT attisdropped`;
  if (installed) return;
  await tx`ALTER TABLE auth.users ADD COLUMN admin_claim boolean NOT NULL DEFAULT false,
    ADD COLUMN is_admin boolean NOT NULL DEFAULT false,
    ADD COLUMN admin_observed_at timestamptz NOT NULL DEFAULT '-infinity'`.simple();
  await tx`CREATE TABLE auth.sources(id text PRIMARY KEY, may_set_admin boolean NOT NULL DEFAULT false,
    updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid)`.simple();
  // Retain legacy Core authority even if later setup refuses an unreadable directory mapping.
  await withoutRoomAccessBackfillEvents(
    tx,
    "auth.users",
    () =>
      tx`UPDATE auth.users SET is_admin=admin,admin_claim=admin WHERE source='core' AND (is_admin IS DISTINCT FROM admin OR admin_claim IS DISTINCT FROM admin)`,
  );
  await tx`
      CREATE FUNCTION auth.account_source_compatibility_admin() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP='UPDATE' AND NEW.source IS DISTINCT FROM OLD.source THEN
          NEW.admin_claim := false; NEW.is_admin := false; NEW.admin_observed_at := '-infinity';
          NEW.account_expires_observed_at := '-infinity';
          -- The previous release's emergency recovery explicitly restores local admin=true.
          IF NEW.source='core' AND NEW.admin THEN NEW.is_admin := true; END IF;
        END IF;
        IF NEW.source='core' THEN
          IF TG_OP='INSERT' THEN
            NEW.is_admin := NEW.is_admin OR NEW.admin;
          ELSIF NEW.admin IS DISTINCT FROM OLD.admin AND NEW.is_admin IS NOT DISTINCT FROM OLD.is_admin THEN
            NEW.is_admin := NEW.admin;
          END IF;
          IF NEW.profile='guest' THEN NEW.is_admin := false; END IF;
          NEW.admin := NEW.is_admin; NEW.admin_claim := NEW.is_admin;
        ELSE
          NEW.admin := false;
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER account_source_compatibility_admin BEFORE INSERT OR UPDATE ON auth.users
        FOR EACH ROW EXECUTE FUNCTION auth.account_source_compatibility_admin();

  `.simple();
};

/** Schema-only consumers also need the current local-account write contract. */
export const migrateAccountAdminSchema = async (db: typeof sql = sql): Promise<void> => {
  const [installed] = await db`SELECT 1 FROM pg_attribute WHERE attrelid='auth.users'::regclass
    AND attname='is_admin' AND NOT attisdropped`;
  if (installed) return;
  await withTableLock(db, "auth.users", async (tx) => {
    await tx`SET LOCAL statement_timeout = '10s'`;
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('core.auth.admins', 0))`;
    await expandAccountAdminSchema(tx);
  });
};

const compatibilityGroup = "cloud:admin";

/** Expand without changing the existing administrator population. Old releases keep their read/write columns. */
export const migrateAccountAdmins = async (db: typeof sql = sql): Promise<void> => {
  const [installed] = await db`SELECT 1 FROM settings.migrations WHERE name='account-admin-fields-v1'`;
  if (installed) return;
  await withTableLock(db, ["auth.users", "auth.groups", "auth.ipa_user_effective_groups", "settings.entries"], async (tx) => {
    await tx`SET LOCAL statement_timeout = '10s'`.simple();
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('core.auth.admins', 0))`;
    const [installed] = await tx`SELECT 1 FROM settings.migrations WHERE name='account-admin-fields-v1'`;
    if (installed) return;
    await tx`LOCK TABLE auth.users, auth.ipa_user_effective_groups, settings.entries IN ACCESS EXCLUSIVE MODE`.simple();
    const [mapping] = await tx<{ value: string }[]>`SELECT value FROM settings.entries WHERE key='freeipa.groups.admin'`;
    let raw: unknown;
    try {
      raw = mapping ? await decryptValue(mapping.value) : ["admins"];
    } catch {
      throw new Error("Cannot migrate account administrators: freeipa.groups.admin is unreadable.");
    }
    if (!Array.isArray(raw) || !raw.every((entry): entry is string => typeof entry === "string"))
      throw new Error("Cannot migrate account administrators: freeipa.groups.admin is unreadable.");
    const normalized = raw.map((entry) => entry.trim()).filter(Boolean);
    const groups = normalized.length ? normalized : ["admins"];
    const [groupTable] = await tx`SELECT 1 WHERE to_regclass('auth.groups') IS NOT NULL`;
    if (groupTable) {
      await tx`LOCK TABLE auth.groups IN SHARE MODE`;
      const [reserved] = await tx`SELECT 1 FROM auth.groups WHERE name=${compatibilityGroup} OR cn=${compatibilityGroup} LIMIT 1`;
      if (reserved) throw new Error("Cannot migrate account administrators: the reserved compatibility group already exists.");
    }
    const [collision] = await tx`SELECT 1 FROM auth.ipa_user_effective_groups WHERE group_name=${compatibilityGroup} LIMIT 1`;
    if (collision) throw new Error("Cannot migrate account administrators: the reserved compatibility group already exists.");
    const before = await tx<{ id: string; source: string }[]>`SELECT u.id,u.source FROM auth.users u WHERE u.profile='user'
      AND CASE WHEN u.provider='local' THEN u.admin ELSE EXISTS (SELECT 1 FROM auth.ipa_user_effective_groups eg
        WHERE eg.user_id=u.id AND eg.group_name=ANY(${tx.array(groups, "text")})) END ORDER BY u.id`;
    await expandAccountAdminSchema(tx);
    // F23: preserve directory ownership where it currently supplies administrators; new sources default off.
    const freeipaMaySetAdmin = before.some((account) => account.source === "freeipa");
    await tx`INSERT INTO auth.sources(id,may_set_admin) VALUES ('freeipa',${freeipaMaySetAdmin}) ON CONFLICT(id) DO UPDATE SET may_set_admin=EXCLUDED.may_set_admin`;
    await withoutRoomAccessBackfillEvents(
      tx,
      "auth.users",
      () => tx`WITH claims AS (
        SELECT u.id,CASE WHEN source='core' THEN admin ELSE EXISTS (
          SELECT 1 FROM auth.ipa_user_effective_groups eg WHERE eg.user_id=u.id
          AND eg.group_name=ANY(${tx.array(groups, "text")})) END AS claim,
          u.id=ANY(${tx.array(
            before.map((account) => account.id),
            "uuid",
          )}) AS effective
        FROM auth.users u
      ) UPDATE auth.users u SET admin_claim=c.claim,is_admin=c.effective FROM claims c
        WHERE u.id=c.id AND (u.admin_claim IS DISTINCT FROM c.claim OR u.is_admin IS DISTINCT FROM c.effective)`,
    );
    const after = await tx<
      { id: string; source: string }[]
    >`SELECT id,source FROM auth.users WHERE is_admin AND profile='user' ORDER BY id`;
    if (JSON.stringify(before) !== JSON.stringify(after))
      throw new Error("Account administrator migration changed the administrator population.");
    await tx`INSERT INTO settings.entries(key,value) VALUES ('freeipa.admin_groups',${await encryptValue(groups)}),
      ('freeipa.groups.admin',${await encryptValue([compatibilityGroup])})
      ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=now(),updated_by=NULL`;
    await withoutRoomAccessBackfillEvents(
      tx,
      "auth.ipa_user_effective_groups",
      () => tx`INSERT INTO auth.ipa_user_effective_groups(user_id,group_name)
      SELECT id,${compatibilityGroup} FROM auth.users WHERE source='freeipa' AND is_admin ON CONFLICT DO NOTHING`,
    );
    await tx`INSERT INTO audit.events(action,outcome,target_type,target_id,metadata)
      SELECT 'accounts.admin.migrated','allowed','user',id::text,jsonb_build_object('source',source)
      FROM auth.users WHERE is_admin AND profile='user'`;
    await tx`INSERT INTO audit.events(action,outcome,target_type,target_id,metadata)
      VALUES ('accounts.source.may_set_admin','allowed','account_source','freeipa',
        jsonb_build_object('maySetAdmin',${freeipaMaySetAdmin},'reason','migration'))`;
    await tx`INSERT INTO settings.migrations(name) VALUES ('account-admin-fields-v1')`;
    await tx`
      CREATE FUNCTION auth.account_admin_compatibility_projection() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.source='freeipa' AND NEW.is_admin THEN
          INSERT INTO auth.ipa_user_effective_groups(user_id,group_name) VALUES(NEW.id,'cloud:admin') ON CONFLICT DO NOTHING;
        ELSE
          DELETE FROM auth.ipa_user_effective_groups WHERE user_id=NEW.id AND group_name='cloud:admin';
        END IF;
        RETURN NULL;
      END $$;
      CREATE TRIGGER account_admin_compatibility_projection_insert AFTER INSERT ON auth.users
        FOR EACH ROW EXECUTE FUNCTION auth.account_admin_compatibility_projection();
      CREATE TRIGGER account_admin_compatibility_projection AFTER UPDATE ON auth.users
        FOR EACH ROW WHEN (OLD.source IS DISTINCT FROM NEW.source OR OLD.is_admin IS DISTINCT FROM NEW.is_admin)
        EXECUTE FUNCTION auth.account_admin_compatibility_projection();

      CREATE FUNCTION auth.retain_account_admin_compatibility() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE owner_id uuid;
      BEGIN
        IF TG_OP='DELETE' THEN owner_id := OLD.user_id; ELSE owner_id := NEW.user_id; END IF;
        IF TG_OP='DELETE' AND OLD.group_name='cloud:admin' AND EXISTS (
          SELECT 1 FROM auth.users WHERE id=owner_id AND source='freeipa' AND is_admin) THEN RETURN NULL; END IF;
        IF TG_OP='UPDATE' AND OLD.group_name='cloud:admin' THEN
          RAISE EXCEPTION 'Reserved account administrator projection' USING ERRCODE='23514';
        END IF;
        IF TG_OP<>'DELETE' AND NEW.group_name='cloud:admin' AND NOT EXISTS (
          SELECT 1 FROM auth.users WHERE id=owner_id AND source='freeipa' AND is_admin) THEN RETURN NULL; END IF;
        IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
      END $$;
      CREATE TRIGGER retain_account_admin_compatibility_insert BEFORE INSERT ON auth.ipa_user_effective_groups
        FOR EACH ROW WHEN (NEW.group_name='cloud:admin') EXECUTE FUNCTION auth.retain_account_admin_compatibility();
      CREATE TRIGGER retain_account_admin_compatibility_update BEFORE UPDATE ON auth.ipa_user_effective_groups
        FOR EACH ROW WHEN (OLD.group_name='cloud:admin' OR NEW.group_name='cloud:admin')
        EXECUTE FUNCTION auth.retain_account_admin_compatibility();
      CREATE TRIGGER retain_account_admin_compatibility BEFORE DELETE ON auth.ipa_user_effective_groups
        FOR EACH ROW WHEN (OLD.group_name='cloud:admin')
        EXECUTE FUNCTION auth.retain_account_admin_compatibility();

      CREATE FUNCTION auth.protect_account_admin_setting() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF OLD.key='freeipa.groups.admin' THEN
          RAISE EXCEPTION 'Administrator groups are a reserved compatibility setting' USING ERRCODE='23514';
        END IF;
        IF TG_OP='DELETE' AND OLD.key='freeipa.admin_groups' THEN
          RAISE EXCEPTION 'Reset source administrator groups through current Cloud settings' USING ERRCODE='23514';
        END IF;
        IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
      END $$;
      CREATE TRIGGER protect_account_admin_setting BEFORE UPDATE OR DELETE ON settings.entries
        FOR EACH ROW EXECUTE FUNCTION auth.protect_account_admin_setting();
    `.simple();
  });
  // Retry this after a failed post-commit invalidation as well. The migration receipt never moves.
  try {
    await invalidateSettingsCache(["freeipa.groups.admin", "freeipa.admin_groups"]);
  } catch {
    console.warn("[accounts] Administrator migration committed; setting caches expire within five minutes");
  }
};
