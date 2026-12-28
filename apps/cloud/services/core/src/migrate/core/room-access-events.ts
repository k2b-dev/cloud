import { sql } from "@k2b/cloud";
import { createIndexes, replaceTrigger, withTableLock } from "@k2b/cloud/services/migration-ddl";
import { sharedWorkstationIdleSeconds } from "@k2b/cloud/services/session/shared-workstation";
import type { SQL } from "bun";

/** What each trigger watches, in the words of `pg_get_triggerdef()`, so that a start finds an unchanged trigger. */
type RoomTrigger = { table: string; name: string; on: string; when?: string; run?: string };

const ROOM_TRIGGERS: RoomTrigger[] = [
  ...[
    "user_groups_v2",
    "ipa_user_effective_groups",
    "group_groups_v2",
    "group_manager_users_v2",
    "group_manager_groups_v2",
    "groups",
    "access",
    "service_accounts",
    "service_account_groups",
    "group_manager_service_accounts",
    "legal_acceptances",
  ].map((table) => ({ table: `auth.${table}`, name: "room_access_changed", on: "INSERT OR DELETE OR UPDATE" })),
  {
    table: "auth.user_ipa_data",
    name: "room_directory_lock_changed",
    on: "UPDATE OF locked_at",
    when: "(old.locked_at IS DISTINCT FROM new.locked_at)",
  },
  { table: "auth.user_ipa_data", name: "room_directory_lock_insert", on: "INSERT", when: "(new.locked_at IS NOT NULL)" },
  { table: "auth.user_ipa_data", name: "room_directory_lock_delete", on: "DELETE", when: "(old.locked_at IS NOT NULL)" },
  {
    table: "auth.service_account_credentials",
    name: "room_credential_changed",
    on: "INSERT OR DELETE OR UPDATE OF status, revoked_at, expires_at, scopes, secret_hash",
  },
  {
    table: "auth.users",
    name: "room_account_changed",
    on: "DELETE OR UPDATE OF auth_epoch, account_expires, provider, source, profile, admin",
  },
  // Older Core releases replace room_account_changed on every start. Keep
  // the field invalidation separate so their startup cannot remove it.
  { table: "auth.users", name: "room_account_admin_changed", on: "UPDATE", when: "(old.is_admin IS DISTINCT FROM new.is_admin)" },
  { table: "auth.users", name: "room_account_status_changed", on: "UPDATE OF status", when: "(old.status IS DISTINCT FROM new.status)" },
  {
    table: "auth.session_families",
    name: "room_session_changed",
    on: "DELETE OR UPDATE OF revoked_at, expires_at, signing_kid, legal_pending",
  },
  // Time passing does not change a row. Put a deadline invalidation into the
  // same durable outbox now; its existing dispatcher delivers it when due.
  {
    table: "auth.users",
    name: "room_account_deadline",
    on: "INSERT OR DELETE OR UPDATE OF account_expires",
    run: "enqueue_room_access_deadline",
  },
  {
    table: "auth.session_families",
    name: "room_session_deadline",
    on: "INSERT OR DELETE OR UPDATE OF expires_at, revoked_at",
    run: "enqueue_room_access_deadline",
  },
  { table: "settings.entries", name: "room_setting_changed", on: "INSERT OR DELETE OR UPDATE", run: "enqueue_room_setting_changed" },
  {
    table: "auth.signing_keys",
    name: "room_signer_changed",
    on: "UPDATE OF state",
    when: "(old.state IS DISTINCT FROM new.state)",
    run: "enqueue_room_signer_changed",
  },
  { table: "auth.signing_keys", name: "room_signer_deleted", on: "DELETE", run: "enqueue_room_signer_changed" },
];

/** Tables with a row for one person, whose changes also concern the accounts of that person with rights of their own. */
const PERSON_TABLES = new Set(
  ["users", "user_ipa_data", "user_groups_v2", "ipa_user_effective_groups", "group_manager_users_v2", "access", "legal_acceptances"].map(
    (table) => `auth.${table}`,
  ),
);

/**
 * What an account of a person with rights of its own needs beside the triggers above. An older Core writes its own text of
 * the functions above again at every start, and its triggers too. So nothing here uses or changes one of those functions:
 * its text would then be too old for the trigger, and a write that has nothing to do with these accounts would fail.
 */
const OWN_ACCOUNT_TRIGGERS: RoomTrigger[] = [
  ...ROOM_TRIGGERS.filter(({ table, run }) => !run && PERSON_TABLES.has(table)).map((trigger) => ({
    ...trigger,
    name: trigger.name.replace("room_", "room_own_"),
    run: "enqueue_own_accounts_changed",
  })),
  {
    table: "auth.users",
    name: "room_own_accounts_deadline",
    on: "UPDATE OF account_expires",
    when: "(old.account_expires IS DISTINCT FROM new.account_expires)",
    run: "enqueue_own_account_deadline",
  },
  // Every update, because another trigger of the table may fill the owner. The function leaves all other accounts alone.
  {
    table: "auth.service_accounts",
    name: "room_own_account_deadline",
    on: "INSERT OR DELETE OR UPDATE",
    run: "enqueue_own_account_deadline",
  },
];

/**
 * Core's existing live outbox carries identity invalidations, including directory-sync writes and cascades.
 *
 * The step touches the outbox and every table that decides access, and a writer holds one of them while it waits for
 * another. So a start without changes takes no table lock, and a change that meets a deadlock or a long wait runs again.
 */
export const migrate = async (db: SQL = sql): Promise<void> => {
  const tables = ["events.outbox", ...new Set(ROOM_TRIGGERS.map((trigger) => trigger.table))];
  await withTableLock(db, tables, async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('cloud.room-access.migrate', 0))`;
    // Keep deadline replacement indexed without giving the generic outbox busy-key
    // probe a full-key index that scans an entire hot-key backlog.
    await createIndexes(tx, "events.outbox", [
      { name: "idx_room_access_deadline_key", definition: "(app_id, kind, ordering_key) WHERE ordering_key LIKE 'identity.deadline.%'" },
    ]);
    await tx`CREATE OR REPLACE FUNCTION auth.publish_room_identity(subject jsonb) RETURNS void LANGUAGE plpgsql AS $$
      DECLARE key text := 'identity.access:' || COALESCE(subject->>'sid', subject->>'userId', subject->>'serviceAccountId', '*');
      BEGIN
        PERFORM events.enqueue(gen_random_uuid(), 'core', 'live', key,
          jsonb_build_object('v', 1, 'k', key, 'd', jsonb_build_object('type', 'identity.access.changed') || subject), key);
      END $$`.simple();
    await tx`CREATE OR REPLACE FUNCTION auth.enqueue_identity_access_changed() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE item jsonb; subject jsonb; candidate record;
      BEGIN
        IF TG_OP = 'UPDATE' AND to_jsonb(OLD) = to_jsonb(NEW) THEN RETURN NULL; END IF;
        FOR item IN SELECT value FROM jsonb_array_elements(jsonb_build_array(
          CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END,
          CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END)) WHERE value <> 'null'::jsonb LOOP
          IF TG_TABLE_NAME = 'groups' THEN item := item || jsonb_build_object('group_id', item->>'id'); END IF;
          subject := CASE
            WHEN TG_TABLE_NAME = 'users' THEN jsonb_build_object('userId', item->>'id')
            WHEN TG_TABLE_NAME = 'session_families' THEN jsonb_build_object('userId', item->>'user_id', 'sid', item->>'sid')
            WHEN item->>'user_id' IS NOT NULL THEN jsonb_build_object('userId', item->>'user_id')
            WHEN TG_TABLE_NAME = 'service_accounts' THEN jsonb_build_object('serviceAccountId', item->>'id')
            WHEN item->>'service_account_id' IS NOT NULL THEN jsonb_build_object('serviceAccountId', item->>'service_account_id')
            ELSE NULL END;
          IF subject IS NOT NULL THEN PERFORM auth.publish_room_identity(subject);
          ELSE
            -- Structural group/grant changes resolve affected principals once at
            -- the source. A group-free grant applies to all accounts.
            FOR candidate IN
              WITH RECURSIVE affected(id) AS (
                SELECT value::uuid FROM jsonb_each_text(item)
                  WHERE key IN ('group_id', 'child_group_id', 'manager_group_id') AND value IS NOT NULL
                UNION SELECT gg.child_group_id FROM auth.group_groups_v2 gg JOIN affected a ON a.id = gg.parent_group_id
              )
              -- Enumerate each membership relation once. Correlated EXISTS under
              -- OR can rescan it for every user when statistics lag a bulk write.
              SELECT u.id FROM auth.users u WHERE NOT EXISTS (SELECT FROM affected)
              UNION SELECT ug.user_id FROM auth.user_groups_v2 ug JOIN affected a ON a.id = ug.group_id
              UNION SELECT ug.user_id FROM auth.ipa_user_effective_groups ug JOIN auth.groups g ON g.name = ug.group_name
                JOIN affected a ON a.id = g.id
            LOOP PERFORM auth.publish_room_identity(jsonb_build_object('userId', candidate.id)); END LOOP;
            FOR candidate IN SELECT id FROM auth.service_accounts LOOP
              PERFORM auth.publish_room_identity(jsonb_build_object('serviceAccountId', candidate.id));
            END LOOP;
          END IF;
        END LOOP;
        RETURN NULL;
      END $$`.simple();
    await tx`CREATE OR REPLACE FUNCTION auth.enqueue_room_access_deadline() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE deadline timestamptz; event_id uuid; event_key text;
      BEGIN
        IF TG_TABLE_NAME = 'users' THEN
          IF TG_OP <> 'DELETE' THEN deadline := NEW.account_expires; END IF;
          event_key := 'identity.deadline.account:' || COALESCE(NEW.id, OLD.id)::text;
        ELSE
          IF TG_OP <> 'DELETE' AND NEW.revoked_at IS NULL THEN deadline := NEW.expires_at; END IF;
          event_key := 'identity.deadline.session:' || COALESCE(NEW.sid, OLD.sid)::text;
          IF TG_OP = 'DELETE' OR NEW.revoked_at IS NOT NULL THEN
            DELETE FROM events.outbox WHERE app_id = 'core' AND kind = 'live' AND ordering_key LIKE 'identity.deadline.%'
              AND ordering_key = 'identity.deadline.idle:' || COALESCE(NEW.sid, OLD.sid)::text;
          END IF;
        END IF;
        DELETE FROM events.outbox WHERE app_id = 'core' AND kind = 'live' AND ordering_key LIKE 'identity.deadline.%' AND ordering_key = event_key;
        IF deadline IS NOT NULL THEN
          event_id := gen_random_uuid();
          PERFORM events.enqueue(event_id, 'core', 'live', event_key,
            jsonb_build_object('v', 1, 'k', event_key, 'd', jsonb_build_object('type', 'identity.access.changed', 'userId', CASE WHEN TG_TABLE_NAME = 'users' THEN to_jsonb(NEW)->>'id' ELSE to_jsonb(NEW)->>'user_id' END, 'sid', CASE WHEN TG_TABLE_NAME = 'session_families' THEN to_jsonb(NEW)->>'sid' ELSE NULL END)));
          UPDATE events.outbox SET attempts = 1, next_attempt_at = GREATEST(clock_timestamp(), deadline) WHERE id = event_id;
        END IF;
        RETURN NULL;
      END $$`.simple();
    // What the accounts of a person with rights of their own reach also depends on the person. A listener knows only the
    // account and never its owner, so the change is told for each account.
    await tx`CREATE OR REPLACE FUNCTION auth.enqueue_own_accounts_changed() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE person text := CASE TG_TABLE_NAME WHEN 'users' THEN 'id' ELSE 'user_id' END; old_row jsonb; new_row jsonb; account record;
      BEGIN
        IF TG_OP <> 'INSERT' THEN old_row := to_jsonb(OLD); END IF;
        IF TG_OP <> 'DELETE' THEN new_row := to_jsonb(NEW); END IF;
        IF old_row = new_row THEN RETURN NULL; END IF;
        FOR account IN SELECT id FROM auth.service_accounts
          WHERE owned_by_user_id IN ((old_row->>person)::uuid, (new_row->>person)::uuid) AND account_access = 'own' LOOP
          PERFORM auth.publish_room_identity(jsonb_build_object('serviceAccountId', account.id));
        END LOOP;
        RETURN NULL;
      END $$`.simple();
    // Replaces the one future invalidation of an account; without a deadline it only cancels.
    await tx`CREATE OR REPLACE FUNCTION auth.schedule_own_account_deadline(account uuid, deadline timestamptz)
      RETURNS void LANGUAGE plpgsql AS $$
      DECLARE event_id uuid := gen_random_uuid(); event_key text := 'identity.deadline.service-account:' || account::text;
      BEGIN
        DELETE FROM events.outbox WHERE app_id = 'core' AND kind = 'live' AND ordering_key LIKE 'identity.deadline.%' AND ordering_key = event_key;
        IF deadline IS NOT NULL THEN
          PERFORM events.enqueue(event_id, 'core', 'live', event_key,
            jsonb_build_object('v', 1, 'k', event_key, 'd', jsonb_build_object('type', 'identity.access.changed', 'serviceAccountId', account)));
          UPDATE events.outbox SET attempts = 1, next_attempt_at = GREATEST(clock_timestamp(), deadline) WHERE id = event_id;
        END IF;
      END $$`.simple();
    // An account with rights of its own ends with its person, and its listeners know only the account.
    await tx`CREATE OR REPLACE FUNCTION auth.enqueue_own_account_deadline() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE deadline timestamptz; account record; is_own boolean; was_own boolean;
      BEGIN
        IF TG_TABLE_NAME = 'users' THEN
          FOR account IN SELECT id FROM auth.service_accounts WHERE owned_by_user_id = NEW.id AND account_access = 'own' LOOP
            PERFORM auth.schedule_own_account_deadline(account.id, NEW.account_expires);
          END LOOP;
          RETURN NULL;
        END IF;
        is_own := TG_OP <> 'DELETE' AND NEW.owned_by_user_id IS NOT NULL AND NEW.account_access = 'own';
        was_own := TG_OP <> 'INSERT' AND OLD.owned_by_user_id IS NOT NULL AND OLD.account_access = 'own';
        IF NOT is_own AND NOT was_own THEN RETURN NULL; END IF;
        IF is_own AND was_own AND OLD.owned_by_user_id = NEW.owned_by_user_id THEN RETURN NULL; END IF;
        -- The lock lets a change of the date that runs at the same time wait, so that it finds this account.
        IF is_own THEN SELECT account_expires INTO deadline FROM auth.users WHERE id = NEW.owned_by_user_id FOR SHARE; END IF;
        PERFORM auth.schedule_own_account_deadline(COALESCE(NEW.id, OLD.id), deadline);
        RETURN NULL;
      END $$`.simple();
    await tx`CREATE OR REPLACE FUNCTION auth.enqueue_room_setting_changed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF COALESCE(NEW.key, OLD.key) IN ('freeipa.groups.admin', 'user.session.shared_workstation_idle_minutes', 'user.category.login.enabled', 'user.category.guest.enabled', 'user.category.freeipa.enabled') THEN
          PERFORM events.enqueue(gen_random_uuid(), 'core', 'live', 'identity.access',
            jsonb_build_object('v', 1, 'k', 'identity.access', 'd', jsonb_build_object('type', 'identity.access.changed')), 'identity.access');
        END IF;
        RETURN NULL;
      END $$`.simple();
    await tx`CREATE OR REPLACE FUNCTION auth.enqueue_room_signer_changed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN PERFORM auth.publish_room_identity('{}'::jsonb); RETURN NULL; END $$`.simple();
    // Before the first deadlines below: their tables stay locked, so no session slips in between.
    for (const { table, name, on, when, run = "enqueue_identity_access_changed" } of [...ROOM_TRIGGERS, ...OWN_ACCOUNT_TRIGGERS]) {
      const condition = when ? ` WHEN (${when})` : "";
      await replaceTrigger(
        tx,
        table,
        name,
        `CREATE TRIGGER ${name} AFTER ${on} ON ${table} FOR EACH ROW${condition} EXECUTE FUNCTION auth.${run}()`,
      );
    }
    await tx`CREATE TABLE IF NOT EXISTS auth.room_access_deadlines_initialized (singleton boolean PRIMARY KEY CHECK(singleton))`.simple();
    const seeded = await tx`INSERT INTO auth.room_access_deadlines_initialized VALUES (true) ON CONFLICT DO NOTHING RETURNING singleton`;
    if (seeded.length) {
      await tx`INSERT INTO events.outbox(id, app_id, kind, ordering_key, payload, attempts, next_attempt_at)
        SELECT gen_random_uuid(), 'core', 'live', 'identity.deadline.account:' || id::text,
          jsonb_build_object('v', 1, 'k', 'identity.access', 'd', jsonb_build_object('type', 'identity.access.changed', 'userId', id)), 1, GREATEST(now(), account_expires)
        FROM auth.users WHERE account_expires IS NOT NULL AND account_expires > now()`;
      await tx`INSERT INTO events.outbox(id, app_id, kind, ordering_key, payload, attempts, next_attempt_at)
        SELECT gen_random_uuid(), 'core', 'live', 'identity.deadline.session:' || sid::text,
          jsonb_build_object('v', 1, 'k', 'identity.access', 'd', jsonb_build_object('type', 'identity.access.changed', 'userId', user_id, 'sid', sid)), 1, expires_at
        FROM auth.session_families WHERE revoked_at IS NULL AND expires_at > now()`;
    }
    await tx`CREATE OR REPLACE FUNCTION auth.reschedule_room_idle_deadlines(timeout_seconds integer) RETURNS void LANGUAGE plpgsql AS $$
      BEGIN
        DELETE FROM events.outbox WHERE app_id = 'core' AND kind = 'live' AND ordering_key LIKE 'identity.deadline.%' AND ordering_key LIKE 'identity.deadline.idle:%';
        INSERT INTO events.outbox(id, app_id, kind, ordering_key, payload, attempts, next_attempt_at)
          SELECT gen_random_uuid(), 'core', 'live', 'identity.deadline.idle:' || sid::text,
            jsonb_build_object('v', 1, 'k', 'identity.access', 'd', jsonb_build_object('type', 'identity.access.changed', 'userId', user_id, 'sid', sid)),
            1, GREATEST(now(), last_input_at + timeout_seconds * interval '1 second')
          FROM auth.session_families WHERE last_input_at IS NOT NULL AND revoked_at IS NULL AND expires_at > now();
      END $$`.simple();
    const idleSeeded =
      await tx`INSERT INTO settings.migrations(name) VALUES ('room-idle-deadlines-v1') ON CONFLICT DO NOTHING RETURNING name`;
    if (idleSeeded.length) {
      // Read policy on the migration's connection, including defaults. Startup
      // must not borrow a cached settings reader's separate pool or snapshot.
      const idleSeconds = await sharedWorkstationIdleSeconds(tx);
      await tx`INSERT INTO events.outbox(id, app_id, kind, ordering_key, payload, attempts, next_attempt_at)
      SELECT gen_random_uuid(), 'core', 'live', 'identity.deadline.idle:' || sid::text,
        jsonb_build_object('v', 1, 'k', 'identity.access', 'd', jsonb_build_object('type', 'identity.access.changed', 'userId', user_id, 'sid', sid)),
        1, GREATEST(now(), last_input_at + ${idleSeconds} * interval '1 second')
      FROM auth.session_families WHERE last_input_at IS NOT NULL AND revoked_at IS NULL AND expires_at > now()`;
    }
  });
};
