import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { createAccess, getEffectivePermission } from "@k2b/cloud/server";
import { serviceAccounts } from "@k2b/cloud/services";
import { mandateOf, prepareAgents } from "../../../../../../../scripts/fixtures/agents";
import { databaseSuite, useMigratedDatabase } from "../../../../../../../scripts/fixtures/test-infra";
import { brokenRules } from "../../../test/service-account-rules.test-fixture";

/**
 * A Core of the release before can start after this one has migrated: a replica that restarts during the update, or a step
 * back. It writes its own text of its functions again. So nothing new may depend on a newer text of one of them.
 *
 * These are the functions of cloud-v0.102.0 beside which newer rules need more: for the accounts of a person with rights of
 * their own, and for the accounts that an app looks after. If a change gives another function of an older release a new
 * meaning, add its older text here.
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
  sql`CREATE OR REPLACE FUNCTION auth.check_code_access_permission() RETURNS trigger AS $$
    DECLARE account_kind TEXT;
    BEGIN
      SELECT kind INTO account_kind FROM auth.service_accounts WHERE id = NEW.service_account_id FOR SHARE;
      IF account_kind = 'code' AND NEW.permission = 'admin' THEN
        RAISE EXCEPTION 'Code accounts cannot receive admin access' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    CREATE OR REPLACE TRIGGER code_access_permission
      BEFORE INSERT OR UPDATE OF service_account_id, permission ON auth.access
      FOR EACH ROW EXECUTE FUNCTION auth.check_code_access_permission()`,
  sql`CREATE OR REPLACE FUNCTION auth.check_code_access_transition() RETURNS trigger AS $$
    BEGIN
      IF NEW.kind = 'code' AND EXISTS (
        SELECT 1 FROM auth.access WHERE service_account_id = NEW.id AND permission = 'admin'
      ) THEN
        RAISE EXCEPTION 'Code accounts cannot retain admin access' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    CREATE OR REPLACE TRIGGER code_access_transition
      BEFORE UPDATE OF kind ON auth.service_accounts
      FOR EACH ROW EXECUTE FUNCTION auth.check_code_access_transition()`,
  sql`CREATE OR REPLACE FUNCTION code.guard_account() RETURNS TRIGGER AS $$
    BEGIN
      IF NEW.service_account_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM auth.service_accounts WHERE id = NEW.service_account_id
        AND kind = 'code' AND name = CASE WHEN NEW.owner_kind = 'app' THEN 'code:app:' || NEW.owner_app_id ELSE 'code:' || NEW.owner_type || ':' || NEW.owner_id END) THEN
        RAISE EXCEPTION 'invalid code account' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql`,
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
  }, 60_000);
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
      requestedBy: { type: "user", userId: person },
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

  test("an account of a person with rights of its own still gets only keys without scopes and no mandate", async () => {
    const person = await addPerson();
    const addKey = (accountId: string, scopes: "NULL" | "'{read}'") => `INSERT INTO auth.service_account_credentials
      (service_account_id, name, token_prefix, secret_hash, scopes)
      VALUES ('${accountId}', 'Example', 'older-core-${++count}', 'hash', ${scopes}) RETURNING service_account_id AS id`;
    const addMandate = (accountId: string) => `INSERT INTO auth.mandates
      (subject_kind, subject_service_account_id, owner_app_id, workload_type, workload_id, policy)
      VALUES ('service_account', '${accountId}', 'inventory', 'inventory.job', 'older-core-${++count}', '{"version": 1}')
      RETURNING subject_service_account_id AS id`;
    const withNewAccount = (statement: string) => `WITH source AS (${statement})
      INSERT INTO auth.service_accounts (id, name, kind, owned_by_user_id, account_access)
      SELECT id, 'Own', NULL, '${person}', 'own' FROM source`;
    const account = await addOwnAccount(person);
    const refused = { errno: "23514", message: expect.stringContaining("rights of its own") };
    for (const statement of [
      addKey(account, "'{read}'"),
      addMandate(account),
      withNewAccount(addKey(crypto.randomUUID(), "'{read}'")),
      withNewAccount(addMandate(crypto.randomUUID())),
    ])
      await expect(sql.unsafe(statement).execute()).rejects.toMatchObject(refused);
    await sql.unsafe(addKey(account, "NULL"));
    await sql.unsafe(withNewAccount(addKey(crypto.randomUUID(), "NULL")));
  });

  test("a mandate for an account with all rights of its person still pauses with the person and the account", async () => {
    const person = await addPerson();
    const account = idOf(
      await sql`INSERT INTO auth.service_accounts (name, kind, delegated_user_id)
        VALUES ('Personal', 'user_delegated', ${person}::uuid) RETURNING id`,
    );
    const mandate = idOf(
      await sql`INSERT INTO auth.mandates
        (subject_kind, subject_service_account_id, owner_app_id, workload_type, workload_id, policy, created_by_user_id)
        VALUES ('service_account', ${account}::uuid, 'inventory', 'inventory.job', ${`older-core-${++count}`}, '{"version": 1}'::jsonb,
          ${person}::uuid) RETURNING id`,
    );
    const state = async () => (await sql<{ state: string }[]>`SELECT state FROM auth.mandates WHERE id = ${mandate}::uuid`)[0]?.state;
    const resume = () => sql`UPDATE auth.mandates SET state = 'active' WHERE id = ${mandate}::uuid`.execute();
    const changes = {
      users: ["locked", person],
      service_accounts: ["disabled", account],
    } as const;
    for (const [table, [status, id]] of Object.entries(changes)) {
      expect(await state()).toBe("active");
      const set = (value: string) => sql`UPDATE auth.${sql(table)} SET status = ${value} WHERE id = ${id}::uuid`.execute();
      await set(status);
      expect(await state()).toBe("paused");
      await expect(resume()).rejects.toMatchObject({ errno: "23514" });
      await set("active");
      expect(await state()).toBe("paused");
      await resume();
    }
  });

  test("an account that an app looks after still gets no key and no Manage, however it became one", async () => {
    const add = async (managed: boolean) =>
      idOf(
        managed
          ? await sql`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id, owned_by_type, owned_by_id,
              account_access, managed_by_app, managed_for_type, managed_for_id)
            VALUES ('Rule', 'resource_bound', 'inventory', 'item', 'item-1', 'inventory.item', 'item-1', 'own', 'inventory',
              'inventory.rule', ${`rule-${++count}`}) RETURNING id`
          : await sql`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
            VALUES ('By hand', 'resource_bound', 'inventory', 'item', 'item-1') RETURNING id`,
      );
    const addKey = (accountId: string) => sql`INSERT INTO auth.service_account_credentials
      (service_account_id, name, kind, token_prefix, secret_hash)
      VALUES (${accountId}::uuid, 'Example', 'api_token', ${`older-core-${++count}`}, 'hash')`;
    const addAccess = (accountId: string, permission: string) => sql<{ id: string }[]>`
      INSERT INTO auth.access (service_account_id, permission) VALUES (${accountId}::uuid, ${permission}) RETURNING id`;
    const manage = (accountId: string) => sql`UPDATE auth.service_accounts
      SET managed_by_app = 'inventory', managed_for_type = 'inventory.rule', managed_for_id = ${`rule-${++count}`}
      WHERE id = ${accountId}::uuid`;
    const refused = { errno: "23514" };

    const managed = await add(true);
    await expect(addKey(managed).execute()).rejects.toMatchObject(refused);
    await expect(addAccess(managed, "admin").execute()).rejects.toMatchObject(refused);
    const written = idOf(await addAccess(managed, "write"));
    await expect(sql`UPDATE auth.access SET permission = 'admin' WHERE id = ${written}::uuid`.execute()).rejects.toMatchObject(refused);

    const [withKey, withManage, plain] = [await add(false), await add(false), await add(false)];
    await addKey(withKey);
    await addAccess(withManage, "admin");
    await expect(manage(withKey).execute()).rejects.toMatchObject(refused);
    await expect(manage(withManage).execute()).rejects.toMatchObject(refused);
    await manage(plain);
  });

  test("the rules for service accounts still hold when one statement adds the account and its key or permission", async () => {
    const person = await addPerson();
    const addKey = (kind: "api_token" | "app_key") =>
      kind === "app_key"
        ? `INSERT INTO auth.service_account_credentials (service_account_id, name, kind, public_key, fingerprint)
            SELECT id, 'Example', 'app_key', '${"A".repeat(43)}', '${"a".repeat(32)}' FROM source RETURNING service_account_id AS id`
        : `INSERT INTO auth.service_account_credentials (service_account_id, name, token_prefix, secret_hash)
            SELECT id, 'Example', 'older-core-${++count}', 'hash' FROM source RETURNING service_account_id AS id`;
    const addAccess = (permission: string) =>
      `INSERT INTO auth.access (service_account_id, permission) SELECT id, '${permission}' FROM source RETURNING service_account_id AS id`;
    const accounts = {
      own: `(id, name, kind, owned_by_user_id, account_access) SELECT id, 'Own', NULL, '${person}'::uuid, 'own'`,
      managed: `(id, name, kind, app_id, resource_type, resource_id, owned_by_type, owned_by_id, account_access, managed_by_app,
        managed_for_type, managed_for_id) SELECT id, 'Rule', 'resource_bound', 'inventory', 'item', 'item-1', 'inventory.item',
        'item-1', 'own', 'inventory', 'inventory.rule', 'rule-${++count}'`,
      // As the older Core writes them.
      code: `(id, name, kind) SELECT id, 'code:inventory.item:older-${++count}', 'code'`,
      app: `(id, name, kind, app_id, resource_type, resource_id) SELECT id, 'App', 'resource_bound', 'older', 'cloud.app', 'older'`,
      organization: `(id, name, kind) SELECT id, 'Organization ${++count}', 'agent'`,
    };
    const write = (first: string, account: keyof typeof accounts) =>
      sql
        .unsafe(
          `WITH source AS (SELECT gen_random_uuid() AS id), first AS (${first})
            INSERT INTO auth.service_accounts ${accounts[account]} FROM first`,
        )
        .execute();
    for (const [first, account] of [
      [addAccess("read"), "own"],
      [addAccess("admin"), "own"],
      [addKey("api_token"), "managed"],
      [addAccess("admin"), "managed"],
      [addKey("api_token"), "code"],
      [addKey("app_key"), "organization"],
    ] as const)
      await expect(write(first, account), `${account}: ${first}`).rejects.toMatchObject({ errno: "23514" });
    await write(addKey("app_key"), "app");
    await write(addKey("api_token"), "organization");
    await write(addAccess("write"), "code");
    expect(await brokenRules()).toEqual([]);
  });

  test("a new account of Code is still tied to its Code", async () => {
    const addCode = (codeId: string, accountId: string, owner: string) => sql`INSERT INTO code.codes
      (id, owner_kind, owner_type, owner_id, service_account_id, title)
      VALUES (${codeId}, 'resource', 'inventory.item', ${owner}, ${accountId}::uuid, 'Example')`;
    // The older Core inserts the account without its Code.
    const account = idOf(
      await sql`INSERT INTO auth.service_accounts (name, kind) VALUES ('code:inventory.item:tied', 'code') RETURNING id`,
    );
    await addCode("c_oldercore1", account, "tied");
    const [facts] =
      await sql`SELECT managed_by_app, managed_for_type, managed_for_id FROM auth.service_accounts WHERE id = ${account}::uuid`;
    expect(facts).toEqual({ managed_by_app: "core", managed_for_type: "core.code", managed_for_id: "c_oldercore1" });

    const taken = idOf(
      await sql`INSERT INTO auth.service_accounts (name, kind, owned_by_type, owned_by_id, account_access, managed_by_app,
          managed_for_type, managed_for_id)
        VALUES ('code:inventory.item:taken', 'code', 'inventory.item', 'taken', 'own', 'core', 'core.code', 'c_another') RETURNING id`,
    );
    await expect(addCode("c_oldercore2", taken, "taken").execute()).rejects.toMatchObject({ errno: "23514" });
  });

  test("an object that has ended still gets no account and no Code", async () => {
    await sql`INSERT INTO auth.ended_resources (type, id) VALUES ('inventory.item', 'ended')`;
    const add = (id: string) => sql`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
      VALUES ('Late', 'resource_bound', 'inventory', 'item', ${id})`;
    const ended = { constraint: "service_account_object_ended" };
    await expect(add("ended").execute()).rejects.toMatchObject(ended);
    await add("other");
    const code = sql`INSERT INTO auth.service_accounts (name, kind) VALUES ('code:inventory.item:ended', 'code')`;
    await expect(code.execute()).rejects.toMatchObject(ended);
  });

  test("an agent still keeps its kind, its levels and its account, and ends with its person", async () => {
    const agents = prepareAgents();
    const refused = { errno: "23514" };
    const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
    const personal = await agents.addPersonal(anna);
    const deleted = await agents.addPersonal(anna);
    await sql`DELETE FROM ai.agents WHERE id = ${deleted.id}::uuid`;
    const group = idOf(
      await sql`INSERT INTO auth.groups (cn, name, provider) VALUES ('older-agents', 'older-agents', 'local') RETURNING id`,
    );
    const team = await agents.addTeam({ grants: [{ principal: { type: "user", userId: ben }, level: "read" }] });
    const grant = idOf(await sql`SELECT access_id AS id FROM ai.agent_access WHERE agent_id = ${team.id}::uuid`);
    const spare = idOf(await sql`INSERT INTO auth.access (user_id, permission) VALUES (${ben}::uuid, 'read') RETURNING id`);
    for (const statement of [
      sql`UPDATE ai.agents SET private_chats = true WHERE id = ${team.id}::uuid`,
      sql`UPDATE auth.access SET permission = 'write' WHERE id = ${grant}::uuid`,
      sql`INSERT INTO ai.agent_access (agent_id, access_id, short_id) VALUES (${personal.id}::uuid, ${spare}::uuid, 'spare')`,
      sql`UPDATE auth.service_accounts SET managed_for_id = 'other' WHERE id = ${team.accountId}::uuid`,
      sql`INSERT INTO auth.access (service_account_id, permission) VALUES (${team.accountId}::uuid, 'admin')`,
      // The default agent stays, a deleted one does not come back, and the account of a personal agent is added to nothing.
      sql`UPDATE ai.agents SET is_default = false WHERE id = ${personal.id}::uuid`,
      sql`DELETE FROM ai.agents WHERE id = ${personal.id}::uuid`,
      sql`UPDATE auth.service_accounts SET status = 'active' WHERE id = ${deleted.accountId}::uuid`,
      sql`DELETE FROM auth.service_accounts WHERE id = ${deleted.accountId}::uuid`,
      sql`INSERT INTO auth.access (service_account_id, permission) VALUES (${personal.accountId}::uuid, 'read')`,
      sql`INSERT INTO auth.service_account_groups (service_account_id, group_id) VALUES (${personal.accountId}::uuid, ${group}::uuid)`,
      sql`INSERT INTO auth.group_manager_service_accounts (service_account_id, group_id) VALUES (${personal.accountId}::uuid, ${group}::uuid)`,
    ])
      await expect(statement.execute()).rejects.toMatchObject(refused);
    await expect(sql`DELETE FROM auth.service_accounts WHERE id = ${personal.accountId}::uuid`.execute()).rejects.toMatchObject({
      errno: "23503",
    });

    expect(await sql`DELETE FROM auth.users WHERE id = ${anna}::uuid RETURNING id`).toHaveLength(1);
    const left = await sql<{ id: string }[]>`SELECT id FROM ai.agents`;
    expect(left.map((agent) => agent.id)).toEqual([team.id]);
    expect(await sql`SELECT id FROM auth.service_accounts WHERE owned_by_user_id = ${anna}::uuid`).toHaveLength(0);
    await sql`DELETE FROM auth.groups WHERE id = ${group}::uuid`;
    await agents.cleanUp();
  });

  test("the mandate of an agent stays as it is, still stops with its person, and nobody else writes it", async () => {
    const agents = prepareAgents();
    const anna = await agents.addPerson();
    const [kept, deleted, team] = [await agents.addPersonal(anna), await agents.addPersonal(anna), await agents.addTeam()];
    const rows = async () =>
      (
        await sql`SELECT mandate.*, mandate.xmin::text AS written FROM auth.mandates mandate
        WHERE workload_type = 'agent' ORDER BY id`
      ).map((row: object) => ({ ...row }));
    const before = await rows();
    // What the releases before run at every start. They look only for the name of the rule, and their own text would fail here.
    await sql.begin(async (tx) => {
      const [installed] = await tx`SELECT 1 FROM pg_constraint
        WHERE conrelid='auth.mandates'::regclass AND conname='mandates_code_entry_policy_check'`;
      if (installed) return;
      await tx`ALTER TABLE auth.mandates ALTER COLUMN policy DROP NOT NULL`;
      await tx`ALTER TABLE auth.mandates ADD CONSTRAINT mandates_code_entry_policy_check CHECK (
        (policy IS NULL AND owner_app_id='runner' AND workload_type='code.version') OR
        (policy IS NOT NULL AND policy->>'version' IS NOT DISTINCT FROM '1')
      )`;
    });
    await sql`UPDATE auth.mandates SET confirmed_at = COALESCE(confirmed_at, created_at)
      WHERE confirmed_at IS NULL AND confirmation_deadline IS NULL`;
    expect(await rows()).toEqual(before);
    expect(before).toHaveLength(3);

    // As its functions write, which do not know this type.
    const nobody = { errno: "23514", message: expect.stringContaining("nobody writes it") };
    for (const { accountId } of [kept, team]) {
      const { mandate_id: id } = (await mandateOf(accountId))!;
      for (const change of [
        sql`UPDATE auth.mandates SET state = 'paused', revision = revision + 1, updated_at = now() WHERE id = ${id}::uuid`,
        sql`UPDATE auth.mandates SET state = 'revoked', revision = revision + 1, revoked_at = now(), revoked_by_user_id = ${anna}::uuid,
          revoke_reason = 'Example' WHERE id = ${id}::uuid`,
        sql`DELETE FROM auth.mandates WHERE id = ${id}::uuid`,
      ])
        await expect(change.execute()).rejects.toMatchObject(nobody);
    }

    const states = async () =>
      (
        await sql<
          { id: string; state: string }[]
        >`SELECT subject_service_account_id AS id, state FROM auth.mandates WHERE workload_type = 'agent'`
      ).reduce<Record<string, string>>((all, { id, state }) => ({ ...all, [id]: state }), {});
    await sql`DELETE FROM ai.agents WHERE id = ${deleted.id}::uuid`;
    await sql`UPDATE auth.users SET status = 'locked' WHERE id = ${anna}::uuid`;
    await sql`UPDATE auth.users SET status = 'active' WHERE id = ${anna}::uuid`;
    expect(await states()).toEqual({ [kept.accountId]: "paused", [deleted.accountId]: "revoked", [team.accountId]: "active" });
    // An agent that such a Core creates gets its mandate as well.
    const late = await agents.addPersonal(anna);
    expect((await states())[late.accountId]).toBe("active");
    await agents.cleanUp();
    expect(await rows()).toEqual([]);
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
