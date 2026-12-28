import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { createAccess, getEffectivePermission } from "@k2b/cloud/server";
import { serviceAccounts } from "@k2b/cloud/services";
import { databaseSuite, useMigratedDatabase } from "../../../../../../../scripts/fixtures/test-infra";

/**
 * A Core of the release before can start after this one has migrated: a replica that restarts during the update, or a step
 * back. It writes its own text of its functions again. So nothing new may depend on a newer text of one of them.
 *
 * These are the functions of cloud-v0.102.0 beside which accounts of a person with rights of their own need more. If a
 * change gives another function of an older release a new meaning, add its older text here.
 */
const olderTexts = () => [
  sql`CREATE OR REPLACE FUNCTION auth.enqueue_identity_access_changed() RETURNS trigger LANGUAGE plpgsql AS $$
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
    END $$`,
  sql`CREATE OR REPLACE FUNCTION auth.enqueue_room_access_deadline() RETURNS trigger LANGUAGE plpgsql AS $$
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
    END $$`,
  sql`CREATE OR REPLACE FUNCTION auth.check_service_account_credential_owner() RETURNS trigger AS $$
    DECLARE account auth.service_accounts%ROWTYPE;
    BEGIN
      SELECT * INTO account FROM auth.service_accounts WHERE id = NEW.service_account_id FOR SHARE;
      IF account.kind = 'code' THEN
        RAISE EXCEPTION 'Code accounts cannot hold credentials' USING ERRCODE = '23514';
      END IF;
      IF NEW.kind = 'app_key' AND NOT (
        account.kind = 'resource_bound' AND account.resource_type = 'cloud.app'
        AND account.resource_id = account.app_id
      ) THEN
        RAISE EXCEPTION 'App keys require a cloud.app account' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql`,
  sql`CREATE OR REPLACE FUNCTION auth.check_service_account_credential_transition() RETURNS trigger AS $$
    BEGIN
      IF EXISTS (SELECT 1 FROM auth.service_account_credentials c WHERE c.service_account_id = NEW.id AND (
        NEW.kind = 'code' OR (c.kind = 'app_key' AND NOT (
          NEW.kind = 'resource_bound' AND NEW.resource_type = 'cloud.app' AND NEW.resource_id = NEW.app_id
        ))
      )) THEN
        RAISE EXCEPTION 'Account credentials do not match its kind or binding' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql`,
];

const idOf = (rows: { id: string }[]) => {
  const id = rows[0]?.id;
  if (!id) throw new Error("The fixture row is missing");
  return id;
};
let count = 0;
const addPerson = async () =>
  idOf(
    await sql`INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES (${`older-core-${++count}`}, 'local', 'user', 'Example Person') RETURNING id`,
  );
const addOwnAccount = async (userId: string) => {
  const created = await serviceAccounts.createOwnOfPerson({ name: `Program ${++count}`, userId, createdBy: userId });
  if (!created.ok) throw new Error(created.error.message);
  return created.data.id;
};
/** The accounts whose open connections hear of a change now. */
const told = async (change: () => PromiseLike<unknown>) => {
  await sql`DELETE FROM events.outbox`;
  await change();
  const rows = await sql<{ id: string }[]>`SELECT DISTINCT payload->'d'->>'serviceAccountId' AS id FROM events.outbox
    WHERE kind = 'live' AND ordering_key LIKE 'identity.access:%' AND payload->'d' ? 'serviceAccountId'`;
  return rows.map((row) => row.id);
};
const deadlineOf = async (accountId: string) => {
  const [row] = await sql<{ at: Date }[]>`SELECT next_attempt_at AS at FROM events.outbox
    WHERE ordering_key = ${`identity.deadline.service-account:${accountId}`}`;
  return row?.at.toISOString() ?? null;
};

databaseSuite()("an older Core that starts after the migration", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  beforeAll(async () => {
    database = await useMigratedDatabase("older_core_start");
    for (const text of olderTexts()) await text.simple();
  });
  afterAll(async () => {
    await database?.drop();
  });

  test("accounts and people are created, changed and deleted as before", async () => {
    const person = await addPerson();
    const accounts = [
      idOf(await sql`INSERT INTO auth.service_accounts (name, kind) VALUES ('Example agent', 'agent') RETURNING id`),
      idOf(
        await sql`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
        VALUES ('Example object', 'resource_bound', 'inventory', 'item', 'item-1') RETURNING id`,
      ),
      idOf(
        await sql`INSERT INTO auth.service_accounts (name, kind, delegated_user_id)
        VALUES ('Example key', 'user_delegated', ${person}::uuid) RETURNING id`,
      ),
      await addOwnAccount(person),
    ];
    for (const id of accounts)
      expect(await sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${id}::uuid RETURNING id`).toHaveLength(1);
    for (const id of accounts.slice(0, 2))
      expect(await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid RETURNING id`).toHaveLength(1);
    expect(await sql`UPDATE auth.users SET status = 'locked' WHERE id = ${person}::uuid RETURNING id`).toHaveLength(1);
    // The last two go with their person.
    expect(await sql`DELETE FROM auth.users WHERE id = ${person}::uuid RETURNING id`).toHaveLength(1);
    expect(await sql`SELECT id FROM auth.service_accounts WHERE owned_by_user_id = ${person}::uuid`).toHaveLength(0);
  });

  test("an account of a person with rights of its own gets no more than before, and its open connections still hear of it", async () => {
    const person = await addPerson();
    const account = await addOwnAccount(person);
    const group = idOf(await sql`INSERT INTO auth.groups (cn, name, provider) VALUES ('older', 'older', 'local') RETURNING id`);
    const join = () => sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${person}::uuid, ${group}::uuid)`;
    await join();
    const basis = idOf(await sql`INSERT INTO auth.access (group_id, permission) VALUES (${group}::uuid, 'admin') RETURNING id`);
    const granted = await createAccess({
      principal: { type: "service_account", serviceAccountId: account },
      permission: "write",
      resourceAccess: { own: [basis], inherited: null },
    });
    if (!granted.ok) throw new Error(granted.error.message);
    const level = () =>
      getEffectivePermission({
        accessIds: [basis, granted.data.id],
        subject: { type: "service_account", serviceAccountId: account },
      });
    expect(await level()).toBe("write");

    expect(await told(() => sql`UPDATE auth.users SET status = 'locked' WHERE id = ${person}::uuid`)).toEqual([account]);
    expect(await level()).toBe("none");
    expect(await told(() => sql`UPDATE auth.users SET status = 'active' WHERE id = ${person}::uuid`)).toEqual([account]);
    expect(await level()).toBe("write");
    expect(await told(() => sql`DELETE FROM auth.user_groups_v2 WHERE user_id = ${person}::uuid AND group_id = ${group}::uuid`)).toEqual([
      account,
    ]);
    expect(await level()).toBe("none");
    await join();
    expect(await level()).toBe("write");
    // Signed out everywhere.
    expect(await told(() => sql`UPDATE auth.users SET auth_epoch = auth_epoch + 1 WHERE id = ${person}::uuid`)).toEqual([account]);

    // The date on which the person expires is told to the account at that time.
    const date = "2099-01-02T03:04:05.000Z";
    await sql`UPDATE auth.users SET account_expires = ${date}::timestamptz WHERE id = ${person}::uuid`;
    expect(await deadlineOf(account)).toBe(date);
    const later = await addOwnAccount(person);
    expect(await deadlineOf(later)).toBe(date);
    await sql`UPDATE auth.users SET account_expires = NULL WHERE id = ${person}::uuid`;
    expect([await deadlineOf(account), await deadlineOf(later)]).toEqual([null, null]);
  });

  test("the key of an app still belongs only to the account of an app", async () => {
    const person = await addPerson();
    const account = await addOwnAccount(person);
    const addAppKey = (accountId: string) => sql`INSERT INTO auth.service_account_credentials
      (service_account_id, name, kind, public_key, fingerprint, oauth_issue_allowed)
      VALUES (${accountId}::uuid, 'Example app key', 'app_key', ${"A".repeat(43)}, ${"a".repeat(32)}, false)`;
    await expect(addAppKey(account).execute()).rejects.toMatchObject({ errno: "23514", message: "App keys require a cloud.app account" });
    const ofApp = idOf(
      await sql`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
      VALUES ('Example app', 'resource_bound', 'inventory', 'cloud.app', 'inventory') RETURNING id`,
    );
    await addAppKey(ofApp);
    await expect(
      sql`UPDATE auth.service_accounts SET kind = NULL, app_id = NULL, resource_type = NULL, resource_id = NULL, owned_by_type = NULL,
        owned_by_id = NULL, managed_by_app = NULL, owned_by_user_id = ${person}::uuid WHERE id = ${ofApp}::uuid`.execute(),
    ).rejects.toMatchObject({ errno: "23514", message: "Account credentials do not match its kind or binding" });
  });
});
